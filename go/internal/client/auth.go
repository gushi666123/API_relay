package client

import (
	"net/http"

	"api-relay/internal/relay"
)

func RequireClient(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		session := relay.SessionFromContext(r.Context())
		if session.CustomerID <= 0 {
			relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "未登录客户中心"})
			return
		}
		app, err := relay.DefaultApp()
		if err != nil {
			relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		customer, err := app.GetCustomer(r.Context(), session.CustomerID)
		if err != nil {
			relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		if customer == nil || customer.IsActive == 0 || customer.LoginFrozen != 0 || customer.LoginUsername == "" {
			session.CustomerID = 0
			session.CustomerUsername = ""
			relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "客户不存在、已禁用或登录已冻结"})
			return
		}
		next.ServeHTTP(w, r)
	})
}
