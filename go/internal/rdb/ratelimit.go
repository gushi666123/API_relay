package rdb

import (
	"context"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

type RateLimitResult struct {
	Allowed           bool
	Remaining         *int
	RetryAfterSeconds int
}

func CheckMinuteRateLimit(ctx context.Context, client *redis.Client, apiKeyID int64, limit int) (RateLimitResult, error) {
	if limit <= 0 {
		return RateLimitResult{Allowed: true, Remaining: nil}, nil
	}
	window := time.Now().UnixMilli() / 60_000
	key := fmt.Sprintf("rate:api-key:%d:%d", apiKeyID, window)
	count, err := client.Incr(ctx, key).Result()
	if err != nil {
		return RateLimitResult{}, err
	}
	if count == 1 {
		if err := client.PExpire(ctx, key, time.Minute).Err(); err != nil {
			return RateLimitResult{}, err
		}
	}
	if int(count) > limit {
		ttl, err := client.PTTL(ctx, key).Result()
		if err != nil {
			return RateLimitResult{}, err
		}
		return RateLimitResult{
			Allowed:           false,
			Remaining:         intPtr(0),
			RetryAfterSeconds: retryAfterSeconds(ttl),
		}, nil
	}
	return RateLimitResult{Allowed: true, Remaining: intPtr(limit - int(count))}, nil
}

func retryAfterSeconds(ttl time.Duration) int {
	if ttl < 0 {
		ttl = 0
	}
	retry := int((ttl + time.Second - 1) / time.Second)
	if retry < 1 {
		return 1
	}
	return retry
}

func intPtr(value int) *int {
	return &value
}
