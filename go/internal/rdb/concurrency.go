package rdb

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"

	"github.com/redis/go-redis/v9"
)

type ConcurrencyLease struct {
	ID   string
	Keys []string
}

type ConcurrencyLimitError struct {
	Scope string
}

func (e *ConcurrencyLimitError) Error() string {
	switch e.Scope {
	case "global":
		return "全局并发已满"
	case "key":
		return "当前 API Key 并发已满"
	case "upstream":
		return "上游渠道并发已满"
	default:
		return "并发已满"
	}
}

func NewLeaseID() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

const AcquireScript = `
local lease = ARGV[1]
local ttl = tonumber(ARGV[2])
for i = 1, #KEYS do
  local limit = tonumber(ARGV[2 + i])
  local count = tonumber(redis.call('SCARD', KEYS[i]) or '0')
  if count >= limit then return i end
end
for i = 1, #KEYS do
  redis.call('SADD', KEYS[i], lease)
  redis.call('PEXPIRE', KEYS[i], ttl)
end
return 0
`

const ReleaseScript = `
for i = 1, #KEYS do
  redis.call('SREM', KEYS[i], ARGV[1])
end
return 1
`

func Acquire(ctx context.Context, client *redis.Client, keys []string, limits []int, ttlMs int) (ConcurrencyLease, int, error) {
	if len(keys) == 0 {
		return ConcurrencyLease{}, 0, errors.New("concurrency keys are required")
	}
	if len(keys) != len(limits) {
		return ConcurrencyLease{}, 0, errors.New("concurrency keys and limits length mismatch")
	}
	if ttlMs <= 0 {
		return ConcurrencyLease{}, 0, errors.New("concurrency ttl must be positive")
	}
	args := make([]any, 0, 2+len(limits))
	leaseID, err := NewLeaseID()
	if err != nil {
		return ConcurrencyLease{}, 0, err
	}
	args = append(args, leaseID, ttlMs)
	for _, limit := range limits {
		if limit <= 0 {
			return ConcurrencyLease{}, 0, errors.New("concurrency limit must be positive")
		}
		args = append(args, limit)
	}
	result, err := client.Eval(ctx, AcquireScript, keys, args...).Int()
	if err != nil {
		return ConcurrencyLease{}, 0, err
	}
	lease := ConcurrencyLease{ID: leaseID, Keys: append([]string(nil), keys...)}
	if result != 0 {
		return lease, result, nil
	}
	return lease, 0, nil
}

func Release(ctx context.Context, client *redis.Client, lease ConcurrencyLease) error {
	if lease.ID == "" || len(lease.Keys) == 0 {
		return nil
	}
	return client.Eval(ctx, ReleaseScript, lease.Keys, lease.ID).Err()
}

func AcquireRequestConcurrency(ctx context.Context, client *redis.Client, apiKeyID int64, globalLimit, keyLimit, ttlMs int) (ConcurrencyLease, error) {
	lease, result, err := Acquire(
		ctx,
		client,
		[]string{"concurrency:global", fmt.Sprintf("concurrency:key:%d", apiKeyID)},
		[]int{globalLimit, keyLimit},
		ttlMs,
	)
	if err != nil {
		return ConcurrencyLease{}, err
	}
	switch result {
	case 0:
		return lease, nil
	case 1:
		return ConcurrencyLease{}, &ConcurrencyLimitError{Scope: "global"}
	case 2:
		return ConcurrencyLease{}, &ConcurrencyLimitError{Scope: "key"}
	default:
		return ConcurrencyLease{}, errors.New("unexpected request concurrency script result")
	}
}

func AcquireUpstreamConcurrency(ctx context.Context, client *redis.Client, channelID int64, limit, ttlMs int) (ConcurrencyLease, error) {
	lease, result, err := Acquire(
		ctx,
		client,
		[]string{fmt.Sprintf("concurrency:upstream:%d", channelID)},
		[]int{limit},
		ttlMs,
	)
	if err != nil {
		return ConcurrencyLease{}, err
	}
	switch result {
	case 0:
		return lease, nil
	case 1:
		return ConcurrencyLease{}, &ConcurrencyLimitError{Scope: "upstream"}
	default:
		return ConcurrencyLease{}, errors.New("unexpected upstream concurrency script result")
	}
}
