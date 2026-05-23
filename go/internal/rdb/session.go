package rdb

import (
	"context"
	"encoding/json"
	"time"

	"github.com/redis/go-redis/v9"
)

type Session struct {
	AdminID  int64  `json:"adminId,omitempty"`
	Username string `json:"username,omitempty"`
}

func SessionKey(sid string) string {
	return "session:" + sid
}

func GetSession(ctx context.Context, client *redis.Client, sid string) (Session, error) {
	raw, err := client.Get(ctx, SessionKey(sid)).Result()
	if err == redis.Nil {
		return Session{}, nil
	}
	if err != nil {
		return Session{}, err
	}
	var session Session
	if err := json.Unmarshal([]byte(raw), &session); err != nil {
		return Session{}, err
	}
	return session, nil
}

func SetSession(ctx context.Context, client *redis.Client, sid string, session Session, ttlSeconds int) error {
	body, err := json.Marshal(session)
	if err != nil {
		return err
	}
	return client.Set(ctx, SessionKey(sid), body, time.Duration(ttlSeconds)*time.Second).Err()
}

func DeleteSession(ctx context.Context, client *redis.Client, sid string) error {
	return client.Del(ctx, SessionKey(sid)).Err()
}
