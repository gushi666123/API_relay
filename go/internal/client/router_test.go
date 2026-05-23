package client

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRootRouteDoesNotCatchUnknownPath(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodGet, "/missing", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

func TestProtectedPlaceholderRequiresClient(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodGet, "/api/dashboard", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
}

func TestKeysHandlerRejectsWrongMethod(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodGet, "/api/keys", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
}

func TestRootRouteRequiresStrippedPrefix(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodGet, "/client", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}
