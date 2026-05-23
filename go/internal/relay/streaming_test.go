package relay

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestWriteStreamChunkDetectsCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	rec := httptest.NewRecorder()
	err := writeStreamChunk(ctx, rec, rec, []byte("data: hello\n"))
	if err == nil {
		t.Fatal("expected disconnect error, got nil")
	}
	if !errors.Is(err, errStreamClientDisconnected) {
		t.Fatalf("error = %v, want errStreamClientDisconnected", err)
	}
}

func TestWriteStreamChunkWritesWhenContextAlive(t *testing.T) {
	rec := httptest.NewRecorder()
	if err := writeStreamChunk(context.Background(), rec, rec, []byte("data: hello\n")); err != nil {
		t.Fatalf("writeStreamChunk error = %v", err)
	}
	if got := rec.Body.String(); got != "data: hello\n" {
		t.Fatalf("body = %q, want %q", got, "data: hello\n")
	}
}

func TestStreamFinalizerRunsOnlyOnce(t *testing.T) {
	var calls int32
	finalizer := &streamFinalizer{}
	run := func() {
		finalizer.Run(func(context.Context) {
			atomic.AddInt32(&calls, 1)
		})
	}

	run()
	run()
	run()

	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("calls = %d, want 1", got)
	}
}

func TestWatchStreamClientDisconnectClosesUpstreamAndCallsCallback(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	body := &testCloser{}
	done := make(chan struct{})
	var callbackCalls int32
	stop := watchStreamClientDisconnect(ctx, body, func() {
		atomic.AddInt32(&callbackCalls, 1)
		close(done)
	})
	defer stop()

	cancel()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("disconnect callback not called")
	}

	if got := atomic.LoadInt32(&callbackCalls); got != 1 {
		t.Fatalf("callback calls = %d, want 1", got)
	}
	if got := atomic.LoadInt32(&body.closed); got != 1 {
		t.Fatalf("body closed = %d, want 1", got)
	}
}

func TestWatchStreamClientDisconnectStopPreventsCallback(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	body := &testCloser{}
	var callbackCalls int32
	stop := watchStreamClientDisconnect(ctx, body, func() {
		atomic.AddInt32(&callbackCalls, 1)
	})
	stop()
	cancel()
	time.Sleep(50 * time.Millisecond)

	if got := atomic.LoadInt32(&callbackCalls); got != 0 {
		t.Fatalf("callback calls = %d, want 0", got)
	}
	if got := atomic.LoadInt32(&body.closed); got != 0 {
		t.Fatalf("body closed = %d, want 0", got)
	}
}

type testCloser struct {
	closed int32
}

func (c *testCloser) Close() error {
	atomic.AddInt32(&c.closed, 1)
	return nil
}

var _ io.Closer = (*testCloser)(nil)

func TestCloneClientWithResponseHeaderTimeoutClearsWholeRequestTimeout(t *testing.T) {
	client := &http.Client{Timeout: 2 * time.Second}

	cloned, err := cloneClientWithResponseHeaderTimeout(client, 5*time.Second)
	if err != nil {
		t.Fatalf("cloneClientWithResponseHeaderTimeout error = %v", err)
	}

	if cloned.Timeout != 0 {
		t.Fatalf("cloned.Timeout = %s, want 0", cloned.Timeout)
	}
	transport, ok := cloned.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("cloned transport type = %T, want *http.Transport", cloned.Transport)
	}
	if transport.ResponseHeaderTimeout != 5*time.Second {
		t.Fatalf("ResponseHeaderTimeout = %s, want 5s", transport.ResponseHeaderTimeout)
	}
}
