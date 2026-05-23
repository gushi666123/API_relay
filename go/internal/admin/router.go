package admin

import (
	"net/http"
	"path/filepath"

	"api-relay/internal/relay"
)

func NewRouter(publicDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(publicDir, "admin", "index.html"))
	})
	mux.HandleFunc("/admin.css", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(publicDir, "admin", "admin.css"))
	})
	mux.HandleFunc("/admin.js", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(publicDir, "admin", "admin.js"))
	})
	mux.HandleFunc("/api/me", MeHandler)
	mux.HandleFunc("/api/login", LoginHandler)
	mux.HandleFunc("/api/logout", LogoutHandler)
	mux.Handle("/api/profile", RequireAdmin(http.HandlerFunc(UpdateProfileHandler)))
	mux.Handle("/api/payment-settings", RequireAdmin(http.HandlerFunc(PaymentSettingsHandler)))
	mux.Handle("/api/channel-monitor-settings", RequireAdmin(http.HandlerFunc(ChannelMonitorSettingsHandler)))
	mux.Handle("/api/backup", RequireAdmin(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		relay.WriteJSON(w, http.StatusGone, map[string]any{
			"error": "运行时数据库已迁移到 PostgreSQL，请使用 PostgreSQL 备份工具导出数据",
		})
	})))
	mux.Handle("/api/dashboard", RequireAdmin(http.HandlerFunc(DashboardHandler)))
	mux.Handle("/api/customers", RequireAdmin(http.HandlerFunc(CustomersHandler)))
	mux.Handle("/api/customer-groups", RequireAdmin(http.HandlerFunc(CustomerGroupsHandler)))
	mux.Handle("/api/customers/", RequireAdmin(http.HandlerFunc(CustomerItemHandler)))
	mux.Handle("/api/keys/", RequireAdmin(http.HandlerFunc(KeyItemHandler)))
	mux.Handle("/api/models", RequireAdmin(http.HandlerFunc(ModelsHandler)))
	mux.Handle("/api/models/", RequireAdmin(http.HandlerFunc(ModelItemHandler)))
	mux.Handle("/api/announcements", RequireAdmin(http.HandlerFunc(AnnouncementsHandler)))
	mux.Handle("/api/announcements/", RequireAdmin(http.HandlerFunc(AnnouncementItemHandler)))
	mux.Handle("/api/feedback/", RequireAdmin(http.HandlerFunc(FeedbackItemHandler)))
	mux.Handle("/api/recharge-requests/", RequireAdmin(http.HandlerFunc(RechargeRequestItemHandler)))
	mux.Handle("/api/channels", RequireAdmin(http.HandlerFunc(ChannelsHandler)))
	mux.Handle("/api/channels/", RequireAdmin(http.HandlerFunc(ChannelItemHandler)))
	return mux
}
