package relay

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestFetchWithTimeoutCancelsSlowStreamingBody(t *testing.T) {
	server := newDelayedStreamServer(80 * time.Millisecond)
	defer server.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatalf("http.NewRequestWithContext error = %v", err)
	}

	resp, err := FetchWithTimeout(context.Background(), http.DefaultClient, req, 30)
	if err != nil {
		t.Fatalf("FetchWithTimeout error = %v", err)
	}
	defer resp.Body.Close()

	_, readErr := io.ReadAll(resp.Body)
	if readErr == nil {
		t.Fatal("expected body read timeout, got nil")
	}
	if !errors.Is(readErr, context.DeadlineExceeded) && !errors.Is(readErr, context.Canceled) {
		t.Fatalf("read error = %v, want deadline exceeded or canceled", readErr)
	}
}

func TestFetchStreamWithResponseHeaderTimeoutAllowsSlowStreamingBody(t *testing.T) {
	server := newDelayedStreamServer(80 * time.Millisecond)
	defer server.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatalf("http.NewRequestWithContext error = %v", err)
	}

	resp, err := FetchStreamWithResponseHeaderTimeout(context.Background(), http.DefaultClient, req, 30)
	if err != nil {
		t.Fatalf("FetchStreamWithResponseHeaderTimeout error = %v", err)
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		t.Fatalf("io.ReadAll error = %v", readErr)
	}
	if got := string(body); got != "data: hello\n\n" {
		t.Fatalf("body = %q, want %q", got, "data: hello\n\n")
	}
}

func newDelayedStreamServer(bodyDelay time.Duration) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		time.Sleep(bodyDelay)
		_, _ = io.WriteString(w, "data: hello\n\n")
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
	}))
}
