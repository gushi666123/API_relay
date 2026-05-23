package rdb

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"
)

func Open(redisURL string) (*redis.Client, error) {
	options, err := redis.ParseURL(redisURL)
	if err != nil {
		return nil, err
	}
	options.MinRetryBackoff = 50 * time.Millisecond
	options.MaxRetryBackoff = time.Second
	client := redis.NewClient(options)
	return client, nil
}

func Ping(ctx context.Context, client *redis.Client) error {
	return client.Ping(ctx).Err()
}
