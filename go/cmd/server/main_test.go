package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"api-relay/internal/config"
)

func TestRedirectToUsesPermanentRedirect(t *testing.T) {
	tests := []struct {
		name     string
		path     string
		location string
	}{
		{name: "admin", path: "/admin", location: "/admin/"},
		{name: "client", path: "/client", location: "/client/"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			handler := redirectTo(tt.location)
			req := httptest.NewRequest(http.MethodGet, tt.path, nil)
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusPermanentRedirect {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusPermanentRedirect)
			}
			if location := rec.Header().Get("Location"); location != tt.location {
				t.Fatalf("location = %q, want %q", location, tt.location)
			}
		})
	}
}

func TestNewServerMuxServesHomeAndAssets(t *testing.T) {
	publicDir := writePublicFixture(t)
	handler := newServerMux(config.Config{}, publicDir)

	tests := []struct {
		name        string
		path        string
		wantStatus  int
		wantContain string
	}{
		{name: "home html", path: "/", wantStatus: http.StatusOK, wantContain: "home page"},
		{name: "home css", path: "/css/main.css", wantStatus: http.StatusOK, wantContain: "background"},
		{name: "home js", path: "/js/main.js", wantStatus: http.StatusOK, wantContain: "console.log"},
		{name: "home asset", path: "/assets/logo.txt", wantStatus: http.StatusOK, wantContain: "asset"},
		{name: "docs redirect", path: "/docs", wantStatus: http.StatusPermanentRedirect},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tt.path, nil)
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tt.wantStatus)
			}
			if tt.wantContain != "" && !contains(rec.Body.String(), tt.wantContain) {
				t.Fatalf("body = %q, want substring %q", rec.Body.String(), tt.wantContain)
			}
		})
	}
}

func TestNewServerMuxPreservesExistingEntryRoutes(t *testing.T) {
	publicDir := writePublicFixture(t)
	handler := newServerMux(config.Config{}, publicDir)

	t.Run("health", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/health", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("content-type = %q, want %q", got, "application/json")
		}
		var body map[string]bool
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode health body: %v", err)
		}
		if !body["ok"] {
			t.Fatalf("health body = %#v, want ok=true", body)
		}
	})

	t.Run("admin redirect", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/admin", nil)
		req.RemoteAddr = "127.0.0.1:1234"
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusPermanentRedirect {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusPermanentRedirect)
		}
		if got := rec.Header().Get("Location"); got != "/admin/" {
			t.Fatalf("location = %q, want %q", got, "/admin/")
		}
	})

	t.Run("admin entry", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/admin/", nil)
		req.RemoteAddr = "127.0.0.1:1234"
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "admin page") {
			t.Fatalf("body = %q, want admin page", rec.Body.String())
		}
	})

	t.Run("client redirect", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/client", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusPermanentRedirect {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusPermanentRedirect)
		}
		if got := rec.Header().Get("Location"); got != "/client/" {
			t.Fatalf("location = %q, want %q", got, "/client/")
		}
	})

	t.Run("client entry", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/client/", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "client page") {
			t.Fatalf("body = %q, want client page", rec.Body.String())
		}
	})

	t.Run("static asset", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/static/admin.html", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "admin page") {
			t.Fatalf("body = %q, want admin page", rec.Body.String())
		}
	})

	t.Run("docs entry", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/docs/", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "docs page") {
			t.Fatalf("body = %q, want docs page", rec.Body.String())
		}
	})

	t.Run("pricing entry", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/pricing/", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "pricing page") {
			t.Fatalf("body = %q, want pricing page", rec.Body.String())
		}
	})

	t.Run("status api", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/status", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
			t.Fatalf("content-type = %q, want %q", got, "application/json; charset=utf-8")
		}
	})

	t.Run("pricing models api", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/pricing/models", nil)
		rec := httptest.NewRecorder()

		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusInternalServerError && rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d or %d", rec.Code, http.StatusOK, http.StatusInternalServerError)
		}
	})
}

func TestDocsHandlers(t *testing.T) {
	docsDir := t.TempDir()
	writeFixtureFile(t, filepath.Join(docsDir, "guide", "intro.md"), "# Intro")
	writeFixtureFile(t, filepath.Join(docsDir, "README.md"), "# Root")

	t.Run("list root", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/docs/list?dir=/", nil)
		rec := httptest.NewRecorder()

		docsListHandler(docsDir).ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !contains(rec.Body.String(), "README.md") || !contains(rec.Body.String(), "guide") {
			t.Fatalf("body = %q, want docs listing", rec.Body.String())
		}
	})

	t.Run("list rejects traversal", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/docs/list?dir=../../secret", nil)
		rec := httptest.NewRecorder()

		docsListHandler(docsDir).ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
		}
	})

	t.Run("read markdown file", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/docs/file?path=guide/intro.md", nil)
		rec := httptest.NewRecorder()

		docsFileHandler(docsDir).ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if got := rec.Header().Get("Content-Type"); got != "text/plain; charset=utf-8" {
			t.Fatalf("content-type = %q, want %q", got, "text/plain; charset=utf-8")
		}
		if rec.Body.String() != "# Intro" {
			t.Fatalf("body = %q, want %q", rec.Body.String(), "# Intro")
		}
	})
}

func TestFailOnRootDemoDuplicates(t *testing.T) {
	t.Run("returns nil when root has no duplicate demo directories", func(t *testing.T) {
		projectRoot := prepareProjectRoot(t)
		withWorkingDir(t, filepath.Join(projectRoot, "go", "cmd", "server"), func() {
			if err := failOnRootDemoDuplicates(); err != nil {
				t.Fatalf("failOnRootDemoDuplicates() error = %v, want nil", err)
			}
		})
	})

	t.Run("fails when root duplicate directory exists", func(t *testing.T) {
		projectRoot := prepareProjectRoot(t)
		if err := os.Mkdir(filepath.Join(projectRoot, "sub2api"), 0o755); err != nil {
			t.Fatalf("mkdir duplicate dir: %v", err)
		}

		withWorkingDir(t, filepath.Join(projectRoot, "go", "cmd", "server"), func() {
			err := failOnRootDemoDuplicates()
			if err == nil {
				t.Fatal("failOnRootDemoDuplicates() error = nil, want non-nil")
			}
			message := err.Error()
			if !contains(message, "sub2api") {
				t.Fatalf("error = %q, want sub2api", message)
			}
			if !contains(message, filepath.Join(projectRoot, "demo")) {
				t.Fatalf("error = %q, want demo path", message)
			}
		})
	})
}

func writePublicFixture(t *testing.T) string {
	t.Helper()

	publicDir := t.TempDir()
	writeFixtureFile(t, filepath.Join(publicDir, "admin.html"), "<!doctype html><title>admin page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "client.html"), "<!doctype html><title>client page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "admin", "index.html"), "<!doctype html><title>admin page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "client", "index.html"), "<!doctype html><title>client page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "Home", "Home.html"), "<!doctype html><title>home page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "Home", "css", "main.css"), "body { background: #000; }")
	writeFixtureFile(t, filepath.Join(publicDir, "Home", "js", "main.js"), "console.log('home');")
	writeFixtureFile(t, filepath.Join(publicDir, "Home", "assets", "logo.txt"), "asset")
	writeFixtureFile(t, filepath.Join(publicDir, "docs", "index.html"), "<!doctype html><title>docs page</title>")
	writeFixtureFile(t, filepath.Join(publicDir, "pricing", "index.html"), "<!doctype html><title>pricing page</title>")

	return publicDir
}

func writeFixtureFile(t *testing.T, path, contents string) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func contains(value, fragment string) bool {
	return strings.Contains(value, fragment)
}

func prepareProjectRoot(t *testing.T) string {
	t.Helper()

	projectRoot := t.TempDir()
	if err := os.Mkdir(filepath.Join(projectRoot, ".trellis"), 0o755); err != nil {
		t.Fatalf("mkdir .trellis: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(projectRoot, "go", "cmd", "server"), 0o755); err != nil {
		t.Fatalf("mkdir go/cmd/server: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(projectRoot, "demo"), 0o755); err != nil {
		t.Fatalf("mkdir demo: %v", err)
	}
	return projectRoot
}

func withWorkingDir(t *testing.T, dir string, fn func()) {
	t.Helper()

	originalWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatalf("chdir %s: %v", dir, err)
	}
	defer func() {
		if err := os.Chdir(originalWD); err != nil {
			t.Fatalf("restore wd: %v", err)
		}
	}()

	fn()
}
