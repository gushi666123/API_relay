package client

import (
	"net/http"
	"path/filepath"
)

func NewRouter(publicDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(publicDir, "client", "index.html"))
	})
	mux.HandleFunc("/client.css", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(publicDir, "client", "client.css"))
	})
	mux.HandleFunc("/client.js", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, filepath.Join(publicDir, "client", "client.js"))
	})
	mux.HandleFunc("/api/me", MeHandler)
	mux.HandleFunc("/api/login", LoginHandler)
	mux.HandleFunc("/api/register/send-code", RegisterSendCodeHandler)
	mux.HandleFunc("/api/register", RegisterHandler)
	mux.HandleFunc("/api/oauth/github/start", GitHubOAuthStartHandler)
	mux.HandleFunc("/api/oauth/github/callback", GitHubOAuthCallbackHandler)
	mux.HandleFunc("/api/logout", LogoutHandler)
	mux.Handle("/api/dashboard", RequireClient(http.HandlerFunc(DashboardHandler)))
	mux.Handle("/api/password", RequireClient(http.HandlerFunc(PasswordHandler)))
	mux.Handle("/api/keys", RequireClient(http.HandlerFunc(KeysHandler)))
	mux.Handle("/api/keys/", RequireClient(http.HandlerFunc(KeyItemHandler)))
	mux.Handle("/api/recharge-requests", RequireClient(http.HandlerFunc(RechargeRequestsHandler)))
	mux.Handle("/api/feedback", RequireClient(http.HandlerFunc(FeedbackHandler)))
	mux.Handle("/api/feedback/", RequireClient(http.HandlerFunc(FeedbackItemHandler)))
	return mux
}
