package db

import (
	"testing"
	"time"
)

func TestParsePoolConfigUsesTSCompatibleDefaults(t *testing.T) {
	config, err := parsePoolConfig("postgres://api_relay:api_relay@127.0.0.1:5432/api_relay")
	if err != nil {
		t.Fatalf("parsePoolConfig failed: %v", err)
	}
	if config.MaxConns != 20 {
		t.Fatalf("MaxConns = %d, want 20", config.MaxConns)
	}
	if config.MaxConnIdleTime != 30*time.Second {
		t.Fatalf("MaxConnIdleTime = %s, want 30s", config.MaxConnIdleTime)
	}
	if config.ConnConfig.ConnectTimeout != 5*time.Second {
		t.Fatalf("ConnectTimeout = %s, want 5s", config.ConnConfig.ConnectTimeout)
	}
}
