package config

import (
	"bufio"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Port                          int
	DatabaseURL                   string
	RedisURL                      string
	DeepseekBaseURL               string
	DeepseekApiKey                string
	AdminSessionSecret            string
	KeyEncryptionSecret           string
	AdminAllowedIPs               []string
	DefaultMaxTokens              int
	GlobalConcurrencyLimit        int
	KeyConcurrencyLimit           int
	UpstreamConcurrencyLimit      int
	ConcurrencyLeaseMs            int
	RateLimitPerMinute            int
	UpstreamTimeoutMs             int
	ChannelTestTimeoutMs          int
	ChannelFailureCooldownMinutes int
	StuckReservationMinutes       int
	AdminLoginMaxFailures         int
	AdminLoginLockMinutes         int
	GitHubClientID                string
	GitHubClientSecret            string
	GitHubOAuthCallbackURL        string
	SMTPHost                      string
	SMTPPort                      int
	SMTPUsername                  string
	SMTPPassword                  string
	SMTPFrom                      string
	PublicBaseURL                 string
}

func Load() (Config, error) {
	loadDotEnv(".env", "../.env", "../../.env", "../../../.env")

	port, err := readIntEnv("PORT", 3000, 1, 65535)
	if err != nil {
		return Config{}, err
	}
	defaultMaxTokens, err := readIntEnv("DEFAULT_MAX_TOKENS", 2048, 1, 1_000_000)
	if err != nil {
		return Config{}, err
	}
	globalConcurrency, err := readIntEnv("GLOBAL_CONCURRENCY_LIMIT", 200, 1, 100_000)
	if err != nil {
		return Config{}, err
	}
	keyConcurrency, err := readIntEnv("KEY_CONCURRENCY_LIMIT", 20, 1, 10_000)
	if err != nil {
		return Config{}, err
	}
	upstreamConcurrency, err := readIntEnv("UPSTREAM_CONCURRENCY_LIMIT", 50, 1, 10_000)
	if err != nil {
		return Config{}, err
	}
	concurrencyLeaseMs, err := readIntEnv("CONCURRENCY_LEASE_MS", 120_000, 1_000, 3_600_000)
	if err != nil {
		return Config{}, err
	}
	rateLimit, err := readIntEnv("RATE_LIMIT_PER_MINUTE", 60, 0, 1_000_000)
	if err != nil {
		return Config{}, err
	}
	upstreamTimeoutMs, err := readIntEnv("UPSTREAM_TIMEOUT_MS", 60_000, 1_000, 3_600_000)
	if err != nil {
		return Config{}, err
	}
	channelTestTimeoutMs, err := readIntEnv("CHANNEL_TEST_TIMEOUT_MS", 10_000, 1_000, 300_000)
	if err != nil {
		return Config{}, err
	}
	channelFailureCooldownMinutes, err := readIntEnv("CHANNEL_FAILURE_COOLDOWN_MINUTES", 5, 1, 1440)
	if err != nil {
		return Config{}, err
	}
	stuckReservationMinutes, err := readIntEnv("STUCK_RESERVATION_MINUTES", 30, 1, 1440)
	if err != nil {
		return Config{}, err
	}
	adminLoginMaxFailures, err := readIntEnv("ADMIN_LOGIN_MAX_FAILURES", 5, 1, 100)
	if err != nil {
		return Config{}, err
	}
	adminLoginLockMinutes, err := readIntEnv("ADMIN_LOGIN_LOCK_MINUTES", 10, 1, 1440)
	if err != nil {
		return Config{}, err
	}
	smtpPort, err := readIntEnv("SMTP_PORT", 587, 1, 65535)
	if err != nil {
		return Config{}, err
	}

	adminSessionSecret, keyEncryptionSecret := resolveSecrets(
		os.Getenv("ADMIN_SESSION_SECRET"),
		os.Getenv("KEY_ENCRYPTION_SECRET"),
	)

	return Config{
		Port:                          port,
		DatabaseURL:                   getEnv("DATABASE_URL", "postgres://api_relay:api_relay@127.0.0.1:5432/api_relay"),
		RedisURL:                      getEnv("REDIS_URL", "redis://127.0.0.1:6379"),
		DeepseekBaseURL:               getEnv("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
		DeepseekApiKey:                os.Getenv("DEEPSEEK_API_KEY"),
		AdminSessionSecret:            adminSessionSecret,
		KeyEncryptionSecret:           keyEncryptionSecret,
		AdminAllowedIPs:               splitCSV(os.Getenv("ADMIN_ALLOWED_IPS")),
		DefaultMaxTokens:              defaultMaxTokens,
		GlobalConcurrencyLimit:        globalConcurrency,
		KeyConcurrencyLimit:           keyConcurrency,
		UpstreamConcurrencyLimit:      upstreamConcurrency,
		ConcurrencyLeaseMs:            concurrencyLeaseMs,
		RateLimitPerMinute:            rateLimit,
		UpstreamTimeoutMs:             upstreamTimeoutMs,
		ChannelTestTimeoutMs:          channelTestTimeoutMs,
		ChannelFailureCooldownMinutes: channelFailureCooldownMinutes,
		StuckReservationMinutes:       stuckReservationMinutes,
		AdminLoginMaxFailures:         adminLoginMaxFailures,
		AdminLoginLockMinutes:         adminLoginLockMinutes,
		GitHubClientID:                os.Getenv("GITHUB_CLIENT_ID"),
		GitHubClientSecret:            os.Getenv("GITHUB_CLIENT_SECRET"),
		GitHubOAuthCallbackURL:        os.Getenv("GITHUB_OAUTH_CALLBACK_URL"),
		SMTPHost:                      os.Getenv("SMTP_HOST"),
		SMTPPort:                      smtpPort,
		SMTPUsername:                  os.Getenv("SMTP_USERNAME"),
		SMTPPassword:                  os.Getenv("SMTP_PASSWORD"),
		SMTPFrom:                      os.Getenv("SMTP_FROM"),
		PublicBaseURL:                 strings.TrimRight(os.Getenv("PUBLIC_BASE_URL"), "/"),
	}, nil
}

func loadDotEnv(names ...string) {
	candidates := make([]string, 0, len(names)+1)
	seen := make(map[string]struct{}, len(names)+1)
	addCandidate := func(name string) {
		fullPath, err := filepath.Abs(name)
		if err != nil {
			return
		}
		fullPath = filepath.Clean(fullPath)
		if _, ok := seen[fullPath]; ok {
			return
		}
		seen[fullPath] = struct{}{}
		candidates = append(candidates, fullPath)
	}

	if projectRoot := findProjectRoot(); projectRoot != "" {
		addCandidate(filepath.Join(projectRoot, ".env"))
	}
	for _, name := range names {
		addCandidate(name)
	}

	for _, fullPath := range candidates {
		file, err := os.Open(fullPath)
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(file)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			index := strings.Index(line, "=")
			if index <= 0 {
				continue
			}
			key := strings.TrimSpace(line[:index])
			value := strings.TrimSpace(line[index+1:])
			if len(value) >= 2 {
				if (strings.HasPrefix(value, "\"") && strings.HasSuffix(value, "\"")) || (strings.HasPrefix(value, "'") && strings.HasSuffix(value, "'")) {
					value = value[1 : len(value)-1]
				}
			}
			if os.Getenv(key) == "" {
				_ = os.Setenv(key, value)
			}
		}
		_ = file.Close()
	}
}

func findProjectRoot() string {
	dir, err := os.Getwd()
	if err != nil {
		return ""
	}
	for {
		if info, statErr := os.Stat(filepath.Join(dir, ".trellis")); statErr == nil && info.IsDir() {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

func getEnv(name, fallback string) string {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	return value
}

func splitCSV(value string) []string {
	if value == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func readIntEnv(name string, fallback, min, max int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, errors.New(name + " must be an integer")
	}
	if value < min || value > max {
		return 0, errors.New(name + " is out of allowed range")
	}
	return value, nil
}

func resolveSecrets(adminSessionSecretEnv, keyEncryptionSecretEnv string) (string, string) {
	adminSessionSecret := adminSessionSecretEnv
	if adminSessionSecret == "" {
		adminSessionSecret = "dev-only-change-this-session-secret"
	}
	keyEncryptionSecret := keyEncryptionSecretEnv
	if keyEncryptionSecret == "" {
		keyEncryptionSecret = adminSessionSecretEnv
	}
	if keyEncryptionSecret == "" {
		keyEncryptionSecret = "dev-only-change-this-key-secret"
	}
	return adminSessionSecret, keyEncryptionSecret
}

func SecurityWarnings(cfg Config) []string {
	warnings := make([]string, 0, 4)
	if strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY")) == "" {
		warnings = append(warnings, "未配置 DEEPSEEK_API_KEY")
	}
	if strings.TrimSpace(os.Getenv("ADMIN_SESSION_SECRET")) == "" || cfg.AdminSessionSecret == "dev-only-change-this-session-secret" {
		warnings = append(warnings, "ADMIN_SESSION_SECRET 仍是默认值")
	}
	if strings.TrimSpace(os.Getenv("KEY_ENCRYPTION_SECRET")) == "" || cfg.KeyEncryptionSecret == "dev-only-change-this-key-secret" {
		warnings = append(warnings, "KEY_ENCRYPTION_SECRET 未单独配置")
	}
	if len(cfg.AdminAllowedIPs) == 0 {
		warnings = append(warnings, "后台 IP 白名单未启用")
	}
	return warnings
}
