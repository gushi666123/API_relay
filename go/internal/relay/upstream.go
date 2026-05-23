package relay

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type TimeoutError struct {
	Message string
}

func (e *TimeoutError) Error() string {
	return e.Message
}

func NormalizeBaseURL(baseURL string) string {
	return strings.TrimRight(baseURL, "/")
}

func UpstreamAPIURL(baseURL, path string) string {
	base := NormalizeBaseURL(baseURL)
	cleanPath := strings.TrimLeft(path, "/")
	if strings.HasSuffix(base, "/anthropic") || hasVersionSuffix(base) {
		return base + "/" + cleanPath
	}
	return base + "/v1/" + cleanPath
}

func UpstreamAPIURLCandidates(baseURL, path, protocol string) []string {
	base := NormalizeBaseURL(baseURL)
	cleanPath := strings.TrimLeft(path, "/")
	if protocol == "anthropic" && strings.HasSuffix(base, "/anthropic") {
		return []string{base + "/v1/" + cleanPath, base + "/" + cleanPath}
	}
	return []string{UpstreamAPIURL(baseURL, path)}
}

func SafeJSONParse[T any](value []byte, fallback T) T {
	var out T
	if err := json.Unmarshal(value, &out); err != nil {
		return fallback
	}
	return out
}

func EstimateTextTokens(input any) int64 {
	raw, err := json.Marshal(input)
	if err != nil {
		raw = []byte("")
	}
	text := string(raw)
	var cjk int
	for _, r := range text {
		if r >= 0x3400 && r <= 0x9fff {
			cjk++
		}
	}
	other := len([]rune(text)) - cjk
	return maxInt64(1, int64(math.Ceil(float64(cjk)*0.8+float64(other)/4)))
}

func ShouldTryNextUpstreamStatus(status int) bool {
	return status == http.StatusUnauthorized ||
		status == http.StatusPaymentRequired ||
		status == http.StatusForbidden ||
		status == http.StatusTooManyRequests ||
		status >= http.StatusInternalServerError
}

func FetchWithTimeout(ctx context.Context, client *http.Client, req *http.Request, timeoutMs int) (*http.Response, error) {
	if client == nil {
		client = http.DefaultClient
	}
	timeoutCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutMs)*time.Millisecond)
	resp, err := client.Do(req.WithContext(timeoutCtx))
	if err != nil {
		cancel()
		return nil, normalizeUpstreamRequestError(timeoutCtx.Err(), err, timeoutMs)
	}
	if resp.Body != nil {
		resp.Body = &cancelOnCloseReadCloser{
			ReadCloser: resp.Body,
			cancel:     cancel,
		}
	} else {
		cancel()
	}
	return resp, nil
}

func FetchStreamWithResponseHeaderTimeout(ctx context.Context, client *http.Client, req *http.Request, timeoutMs int) (*http.Response, error) {
	if client == nil {
		client = http.DefaultClient
	}
	streamClient, err := cloneClientWithResponseHeaderTimeout(client, time.Duration(timeoutMs)*time.Millisecond)
	if err != nil {
		return nil, err
	}
	resp, err := streamClient.Do(req.WithContext(ctx))
	if err != nil {
		return nil, normalizeUpstreamRequestError(ctx.Err(), err, timeoutMs)
	}
	return resp, nil
}

type cancelOnCloseReadCloser struct {
	io.ReadCloser
	cancel func()
}

func (r *cancelOnCloseReadCloser) Close() error {
	if r.cancel != nil {
		defer r.cancel()
	}
	if r.ReadCloser == nil {
		return nil
	}
	return r.ReadCloser.Close()
}

func cloneClientWithResponseHeaderTimeout(client *http.Client, timeout time.Duration) (*http.Client, error) {
	transport, err := cloneTransportWithResponseHeaderTimeout(client.Transport, timeout)
	if err != nil {
		return nil, err
	}
	cloned := *client
	cloned.Timeout = 0
	cloned.Transport = transport
	return &cloned, nil
}

func cloneTransportWithResponseHeaderTimeout(base http.RoundTripper, timeout time.Duration) (http.RoundTripper, error) {
	if base == nil {
		base = http.DefaultTransport
	}
	transport, ok := base.(*http.Transport)
	if !ok {
		return nil, errors.New("当前 HTTP 客户端不支持流式响应头超时配置")
	}
	cloned := transport.Clone()
	cloned.ResponseHeaderTimeout = timeout
	return cloned, nil
}

func normalizeUpstreamRequestError(ctxErr error, err error, timeoutMs int) error {
	if errors.Is(ctxErr, context.DeadlineExceeded) || isTimeoutError(err) {
		return &TimeoutError{Message: "上游请求超时：" + strconvI(timeoutMs) + "ms"}
	}
	if errors.Is(ctxErr, context.Canceled) {
		return errors.New("上游请求已取消")
	}
	return err
}

func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	if os.IsTimeout(err) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func hasVersionSuffix(baseURL string) bool {
	index := strings.LastIndex(baseURL, "/")
	if index < 0 || index == len(baseURL)-1 {
		return false
	}
	last := baseURL[index+1:]
	if len(last) < 2 || last[0] != 'v' {
		return false
	}
	for _, r := range last[1:] {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func strconvI(value int) string {
	return strconv.FormatInt(int64(value), 10)
}
