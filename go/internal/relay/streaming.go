package relay

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
)

var errStreamClientDisconnected = errors.New("stream client disconnected")

func writeStreamChunk(ctx context.Context, w http.ResponseWriter, flusher http.Flusher, chunk []byte) error {
	if len(chunk) == 0 {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("%w: %v", errStreamClientDisconnected, err)
		}
		return nil
	}
	if _, err := w.Write(chunk); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return fmt.Errorf("%w: %v", errStreamClientDisconnected, ctxErr)
		}
		return fmt.Errorf("%w: %v", errStreamClientDisconnected, err)
	}
	flusher.Flush()
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("%w: %v", errStreamClientDisconnected, err)
	}
	return nil
}

func runStreamFinalize(fn func(context.Context)) {
	finalizeCtx, cancel := finalizeContext()
	defer cancel()
	fn(finalizeCtx)
}

type streamFinalizer struct {
	once sync.Once
}

func (f *streamFinalizer) Run(fn func(context.Context)) {
	if f == nil || fn == nil {
		return
	}
	f.once.Do(func() {
		runStreamFinalize(fn)
	})
}

func watchStreamClientDisconnect(ctx context.Context, upstreamBody io.Closer, onDisconnect func()) func() {
	done := make(chan struct{})
	var once sync.Once
	go func() {
		select {
		case <-ctx.Done():
			select {
			case <-done:
				return
			default:
			}
			if upstreamBody != nil {
				_ = upstreamBody.Close()
			}
			if onDisconnect != nil {
				onDisconnect()
			}
		case <-done:
		}
	}()
	return func() {
		once.Do(func() {
			close(done)
		})
	}
}
