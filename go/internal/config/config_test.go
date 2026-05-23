package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveSecrets(t *testing.T) {
	tests := []struct {
		name          string
		adminEnv      string
		keyEnv        string
		wantAdmin     string
		wantKeySecret string
	}{
		{
			name:          "defaults when both envs missing",
			wantAdmin:     "dev-only-change-this-session-secret",
			wantKeySecret: "dev-only-change-this-key-secret",
		},
		{
			name:          "key falls back to admin env when only admin is set",
			adminEnv:      "shared-secret",
			wantAdmin:     "shared-secret",
			wantKeySecret: "shared-secret",
		},
		{
			name:          "key env wins over admin env",
			adminEnv:      "admin-secret",
			keyEnv:        "key-secret",
			wantAdmin:     "admin-secret",
			wantKeySecret: "key-secret",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gotAdmin, gotKey := resolveSecrets(test.adminEnv, test.keyEnv)
			if gotAdmin != test.wantAdmin {
				t.Fatalf("admin secret = %q, want %q", gotAdmin, test.wantAdmin)
			}
			if gotKey != test.wantKeySecret {
				t.Fatalf("key secret = %q, want %q", gotKey, test.wantKeySecret)
			}
		})
	}
}

func TestLoadDotEnvFindsRepoRootFromGoSubdir(t *testing.T) {
	originalWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd failed: %v", err)
	}

	tempRoot := t.TempDir()
	t.Cleanup(func() {
		_ = os.Unsetenv("GO_CONFIG_TEST_ONLY")
		_ = os.Chdir(originalWD)
	})
	goDir := filepath.Join(tempRoot, "go")
	internalDir := filepath.Join(goDir, "internal", "config")
	if err := os.MkdirAll(internalDir, 0o755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tempRoot, ".env"), []byte("GO_CONFIG_TEST_ONLY=from-root\n"), 0o644); err != nil {
		t.Fatalf("write .env failed: %v", err)
	}
	if err := os.Chdir(internalDir); err != nil {
		t.Fatalf("chdir failed: %v", err)
	}

	loadDotEnv(".env", "../.env", "../../.env", "../../../.env")

	if got := os.Getenv("GO_CONFIG_TEST_ONLY"); got != "from-root" {
		t.Fatalf("env = %q, want %q", got, "from-root")
	}
}

func TestLoadDotEnvSkipsEmptyCloserFile(t *testing.T) {
	originalWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd failed: %v", err)
	}

	tempRoot := t.TempDir()
	t.Cleanup(func() {
		_ = os.Unsetenv("GO_CONFIG_TEST_EMPTY")
		_ = os.Chdir(originalWD)
	})
	goDir := filepath.Join(tempRoot, "go")
	internalDir := filepath.Join(goDir, "internal", "config")
	if err := os.MkdirAll(internalDir, 0o755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(goDir, ".env"), []byte(""), 0o644); err != nil {
		t.Fatalf("write empty go .env failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tempRoot, ".env"), []byte("GO_CONFIG_TEST_EMPTY=from-root\n"), 0o644); err != nil {
		t.Fatalf("write root .env failed: %v", err)
	}
	if err := os.Chdir(internalDir); err != nil {
		t.Fatalf("chdir failed: %v", err)
	}

	loadDotEnv(".env", "../.env", "../../.env", "../../../.env")

	if got := os.Getenv("GO_CONFIG_TEST_EMPTY"); got != "from-root" {
		t.Fatalf("env = %q, want %q", got, "from-root")
	}
}

func TestLoadDotEnvPrefersProjectRootFile(t *testing.T) {
	originalWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd failed: %v", err)
	}

	tempRoot := t.TempDir()
	t.Cleanup(func() {
		_ = os.Unsetenv("GO_CONFIG_TEST_PREFERRED")
		_ = os.Chdir(originalWD)
	})
	goDir := filepath.Join(tempRoot, "go")
	internalDir := filepath.Join(goDir, "internal", "config")
	if err := os.MkdirAll(filepath.Join(tempRoot, ".trellis"), 0o755); err != nil {
		t.Fatalf("mkdir .trellis failed: %v", err)
	}
	if err := os.MkdirAll(internalDir, 0o755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(goDir, ".env"), []byte("GO_CONFIG_TEST_PREFERRED=from-go\n"), 0o644); err != nil {
		t.Fatalf("write go .env failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tempRoot, ".env"), []byte("GO_CONFIG_TEST_PREFERRED=from-root\n"), 0o644); err != nil {
		t.Fatalf("write root .env failed: %v", err)
	}
	if err := os.Chdir(internalDir); err != nil {
		t.Fatalf("chdir failed: %v", err)
	}

	loadDotEnv(".env", "../.env", "../../.env", "../../../.env")

	if got := os.Getenv("GO_CONFIG_TEST_PREFERRED"); got != "from-root" {
		t.Fatalf("env = %q, want %q", got, "from-root")
	}
}

func TestLoadDotEnvAllowsGoEnvToFillMissingRootValues(t *testing.T) {
	originalWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd failed: %v", err)
	}

	tempRoot := t.TempDir()
	t.Cleanup(func() {
		_ = os.Unsetenv("GO_CONFIG_TEST_ROOT_ONLY")
		_ = os.Unsetenv("GO_CONFIG_TEST_GO_ONLY")
		_ = os.Chdir(originalWD)
	})
	goDir := filepath.Join(tempRoot, "go")
	internalDir := filepath.Join(goDir, "internal", "config")
	if err := os.MkdirAll(filepath.Join(tempRoot, ".trellis"), 0o755); err != nil {
		t.Fatalf("mkdir .trellis failed: %v", err)
	}
	if err := os.MkdirAll(internalDir, 0o755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(tempRoot, ".env"),
		[]byte("GO_CONFIG_TEST_ROOT_ONLY=from-root\n"),
		0o644,
	); err != nil {
		t.Fatalf("write root .env failed: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(goDir, ".env"),
		[]byte("GO_CONFIG_TEST_GO_ONLY=from-go\n"),
		0o644,
	); err != nil {
		t.Fatalf("write go .env failed: %v", err)
	}
	if err := os.Chdir(internalDir); err != nil {
		t.Fatalf("chdir failed: %v", err)
	}

	loadDotEnv(".env", "../.env", "../../.env", "../../../.env")

	if got := os.Getenv("GO_CONFIG_TEST_ROOT_ONLY"); got != "from-root" {
		t.Fatalf("root env = %q, want %q", got, "from-root")
	}
	if got := os.Getenv("GO_CONFIG_TEST_GO_ONLY"); got != "from-go" {
		t.Fatalf("go env = %q, want %q", got, "from-go")
	}
}

func TestSecurityWarnings(t *testing.T) {
	t.Setenv("DEEPSEEK_API_KEY", "")
	t.Setenv("ADMIN_SESSION_SECRET", "")
	t.Setenv("KEY_ENCRYPTION_SECRET", "")

	cfg := Config{
		AdminSessionSecret:  "dev-only-change-this-session-secret",
		KeyEncryptionSecret: "dev-only-change-this-key-secret",
	}

	got := SecurityWarnings(cfg)
	want := []string{
		"未配置 DEEPSEEK_API_KEY",
		"ADMIN_SESSION_SECRET 仍是默认值",
		"KEY_ENCRYPTION_SECRET 未单独配置",
		"后台 IP 白名单未启用",
	}

	if len(got) != len(want) {
		t.Fatalf("warnings len = %d, want %d (%v)", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("warning[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}
