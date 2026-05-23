package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type ChannelTestResult struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

type ChannelTestSummary struct {
	OK        bool                `json:"ok"`
	Total     int                 `json:"total"`
	Succeeded int                 `json:"succeeded"`
	Failed    int                 `json:"failed"`
	Results   []ChannelTestResult `json:"results"`
}

func firstChannelModel(channel UpstreamChannel) string {
	for _, item := range strings.Split(channel.Models, ",") {
		item = strings.TrimSpace(item)
		if item != "" {
			return item
		}
	}
	return ""
}

func defaultAnthropicTestModel(channel UpstreamChannel) string {
	if configured := firstChannelModel(channel); configured != "" {
		return configured
	}
	switch channel.Provider {
	case "deepseek":
		return "deepseek-v4-pro"
	case "minimax":
		return "MiniMax-M2.7"
	case "glm":
		return "glm-5.1"
	case "mimo":
		return "mimo-v2.5"
	default:
		return "claude-sonnet-4-20250514"
	}
}

func (a *App) testOpenAICompatibleChannel(ctx context.Context, channel UpstreamChannel, apiKey string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, UpstreamAPIURL(channel.BaseURL, "/models"), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	return FetchWithTimeout(ctx, http.DefaultClient, req, a.Config.ChannelTestTimeoutMs)
}

func (a *App) testAnthropicChannel(ctx context.Context, channel UpstreamChannel, apiKey string) (*http.Response, error) {
	payload, _ := json.Marshal(map[string]any{
		"model":      defaultAnthropicTestModel(channel),
		"max_tokens": 1,
		"messages": []map[string]string{
			{
				"role":    "user",
				"content": "ping",
			},
		},
	})
	var lastResp *http.Response
	for _, url := range UpstreamAPIURLCandidates(channel.BaseURL, "/messages", "anthropic") {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		req.Header.Set("x-api-key", apiKey)
		req.Header.Set("Authorization", "Bearer "+apiKey)
		req.Header.Set("anthropic-version", "2023-06-01")
		req.Header.Set("content-type", "application/json")
		resp, err := FetchWithTimeout(ctx, http.DefaultClient, req, a.Config.ChannelTestTimeoutMs)
		if err != nil {
			if lastResp != nil && lastResp.Body != nil {
				_ = lastResp.Body.Close()
			}
			return nil, err
		}
		if resp.StatusCode != http.StatusNotFound {
			if lastResp != nil && lastResp.Body != nil {
				_ = lastResp.Body.Close()
			}
			return resp, nil
		}
		if lastResp != nil && lastResp.Body != nil {
			_ = lastResp.Body.Close()
		}
		lastResp = resp
	}
	if lastResp == nil {
		return nil, fmt.Errorf("未生成可用请求地址")
	}
	return lastResp, nil
}

func (a *App) TestUpstreamChannel(ctx context.Context, channel UpstreamChannel) ChannelTestResult {
	result := ChannelTestResult{ID: channel.ID, Name: channel.Name}
	apiKey, err := a.GetUpstreamChannelAPIKey(channel)
	if err != nil {
		result.Message = upstreamChannelKeyUnavailableMessage
		_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "failed", result.Message)
		return result
	}
	if strings.TrimSpace(apiKey) == "" {
		result.Message = "未配置 API Key"
		_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "failed", result.Message)
		return result
	}

	started := time.Now()
	var resp *http.Response
	if channel.Protocol == "anthropic" {
		resp, err = a.testAnthropicChannel(ctx, channel, apiKey)
	} else {
		resp, err = a.testOpenAICompatibleChannel(ctx, channel, apiKey)
	}
	if err != nil {
		result.Message = err.Error()
		_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
			ID:              channel.ID,
			Message:         result.Message,
			CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
			Timeout:         strings.Contains(strings.ToLower(result.Message), "超时") || strings.Contains(strings.ToLower(result.Message), "timeout"),
		})
		_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "failed", result.Message)
		return result
	}
	if resp != nil && resp.Body != nil {
		defer resp.Body.Close()
	}

	raw, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		result.Message = readErr.Error()
		_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
			ID:              channel.ID,
			Message:         result.Message,
			CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
		})
		_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "failed", result.Message)
		return result
	}

	elapsedMs := time.Since(started).Milliseconds()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		result.OK = true
		result.Message = fmt.Sprintf("连接成功，HTTP %d，耗时 %dms", resp.StatusCode, elapsedMs)
		if channel.Protocol == "anthropic" {
			result.Message += "，测试模型 " + defaultAnthropicTestModel(channel)
		}
		_ = a.RecordUpstreamChannelSuccess(context.Background(), channel.ID, &elapsedMs)
		_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "succeeded", result.Message)
		return result
	}

	result.Message = fmt.Sprintf("连接失败，HTTP %d：%s", resp.StatusCode, trimRunes(strings.TrimSpace(string(raw)), 300))
	_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
		ID:              channel.ID,
		Message:         result.Message,
		CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
		LatencyMs:       &elapsedMs,
	})
	_ = a.UpdateUpstreamChannelTestResult(context.Background(), channel.ID, "failed", result.Message)
	return result
}

func (a *App) TestAllActiveUpstreamChannels(ctx context.Context, recordMonitorRun bool) (ChannelTestSummary, error) {
	channels, err := a.ListUpstreamChannels(ctx, false)
	if err != nil {
		return ChannelTestSummary{}, err
	}
	results := make([]ChannelTestResult, 0, len(channels))
	succeeded := 0
	for _, channel := range channels {
		if channel.IsActive == 0 {
			continue
		}
		result := a.TestUpstreamChannel(ctx, channel)
		results = append(results, result)
		if result.OK {
			succeeded++
		}
	}
	summary := ChannelTestSummary{
		OK:        len(results) == succeeded,
		Total:     len(results),
		Succeeded: succeeded,
		Failed:    len(results) - succeeded,
		Results:   results,
	}
	if recordMonitorRun {
		_ = a.RecordChannelMonitorRun(context.Background(), int64(summary.Total), int64(summary.Succeeded), int64(summary.Failed))
	}
	return summary, nil
}
