package admin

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

func TestProtectedPlaceholderRequiresAdmin(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodPost, "/api/dashboard", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
}

func TestRootRouteRequiresStrippedPrefix(t *testing.T) {
	handler := NewRouter(".")
	req := httptest.NewRequest(http.MethodGet, "/admin", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

func TestCustomerDeleteRejectsGet(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/customers/7/delete", nil)
	rec := httptest.NewRecorder()

	CustomerItemHandler(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
}
