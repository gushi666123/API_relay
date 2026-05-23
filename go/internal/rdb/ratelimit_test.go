package rdb

import (
	"testing"
	"time"
)

func TestRetryAfterSecondsRoundsUpLikeTS(t *testing.T) {
	tests := []struct {
		ttl  time.Duration
		want int
	}{
		{ttl: 1500 * time.Millisecond, want: 2},
		{ttl: time.Second, want: 1},
		{ttl: time.Millisecond, want: 1},
		{ttl: -1, want: 1},
	}

	for _, test := range tests {
		if got := retryAfterSeconds(test.ttl); got != test.want {
			t.Fatalf("retryAfterSeconds(%s) = %d, want %d", test.ttl, got, test.want)
		}
	}
}

func TestUnlimitedRateLimitUsesNilRemainingLikeTS(t *testing.T) {
	result, err := CheckMinuteRateLimit(nil, nil, 123, 0)
	if err != nil {
		t.Fatalf("expected unlimited rate limit to bypass redis, got error: %v", err)
	}
	if !result.Allowed {
		t.Fatal("expected unlimited rate limit to be allowed")
	}
	if result.Remaining != nil {
		t.Fatalf("expected nil remaining for unlimited rate limit, got %d", *result.Remaining)
	}
	if result.RetryAfterSeconds != 0 {
		t.Fatalf("retryAfterSeconds = %d, want 0", result.RetryAfterSeconds)
	}
}
