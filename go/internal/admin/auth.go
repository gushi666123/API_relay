package admin

import (
	"net"
	"net/http"
	"strings"

	"api-relay/internal/config"
)

func RequireAdminIP(cfg config.Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(cfg.AdminAllowedIPs) == 0 {
			next.ServeHTTP(w, r)
			return
		}
		ip := clientIP(r.RemoteAddr)
		for _, allowed := range cfg.AdminAllowedIPs {
			if normalizeIP(allowed) == ip {
				next.ServeHTTP(w, r)
				return
			}
		}
		http.Error(w, "当前 IP 不允许访问后台："+ip, http.StatusForbidden)
	})
}

func clientIP(remote string) string {
	host, _, err := net.SplitHostPort(remote)
	if err == nil {
		return normalizeIP(host)
	}
	return normalizeIP(remote)
}

func normalizeIP(value string) string {
	return strings.TrimPrefix(value, "::ffff:")
}
