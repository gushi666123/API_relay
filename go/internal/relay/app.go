package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	appconfig "api-relay/internal/config"
	appcrypto "api-relay/internal/crypto"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type App struct {
	Config appconfig.Config
	DB     *pgxpool.Pool
	Redis  *redis.Client
}

var defaultApp *App

type Session struct {
	AdminID              int64  `json:"adminId,omitempty"`
	Username             string `json:"username,omitempty"`
	CustomerID           int64  `json:"customerId,omitempty"`
	CustomerUsername     string `json:"customerUsername,omitempty"`
	OAuthState           string `json:"oauthState,omitempty"`
	OAuthRedirectTo      string `json:"oauthRedirectTo,omitempty"`
	RegisterEmail        string `json:"registerEmail,omitempty"`
	RegisterName         string `json:"registerName,omitempty"`
	RegisterPasswordHash string `json:"registerPasswordHash,omitempty"`
	RegisterCodeHash     string `json:"registerCodeHash,omitempty"`
	RegisterExpiresAt    string `json:"registerExpiresAt,omitempty"`
}

type sessionContextKey struct{}

type statusError struct {
	Status  int
	Message string
}

func (e *statusError) Error() string {
	return e.Message
}

func NewApp(cfg appconfig.Config, pool *pgxpool.Pool, redisClient *redis.Client) *App {
	return &App{
		Config: cfg,
		DB:     pool,
		Redis:  redisClient,
	}
}

func SetDefaultApp(app *App) {
	defaultApp = app
}

func DefaultApp() (*App, error) {
	if defaultApp == nil {
		return nil, errors.New("go relay app is not initialized")
	}
	return defaultApp, nil
}

func (a *App) SessionMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sid := ""
		session := &Session{}
		if cookie, err := r.Cookie(appcrypto.SessionCookieName()); err == nil {
			value, signature, ok := splitSignedCookie(cookie.Value)
			if ok && appcrypto.VerifySessionSignature(a.Config.AdminSessionSecret, value, signature) {
				sid = value
				if stored, err := a.Redis.Get(r.Context(), sessionKey(sid)).Result(); err == nil && stored != "" {
					_ = json.Unmarshal([]byte(stored), session)
				}
			}
		}
		if sid == "" {
			nextSID, err := appcrypto.NewSessionID()
			if err != nil {
				WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": "会话初始化失败"})
				return
			}
			sid = nextSID
		}

		http.SetCookie(w, &http.Cookie{
			Name:     appcrypto.SessionCookieName(),
			Value:    sid + "." + appcrypto.SignSessionID(a.Config.AdminSessionSecret, sid),
			Path:     "/",
			MaxAge:   appcrypto.SessionTTLSeconds(),
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
		})

		ctx := context.WithValue(r.Context(), sessionContextKey{}, session)
		next.ServeHTTP(w, r.WithContext(ctx))

		body, err := json.Marshal(session)
		if err != nil {
			return
		}
		_ = a.Redis.Set(context.Background(), sessionKey(sid), body, sessionTTL()).Err()
	})
}

func SessionFromContext(ctx context.Context) *Session {
	session, _ := ctx.Value(sessionContextKey{}).(*Session)
	if session == nil {
		return &Session{}
	}
	return session
}

func ClearSession(session *Session) {
	if session == nil {
		return
	}
	*session = Session{}
}

func WriteJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func DecodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return err
	}
	if decoder.More() {
		return errors.New("请求体必须是单个 JSON 对象")
	}
	return nil
}

func DecodeJSONObjectBody(w http.ResponseWriter, r *http.Request) (map[string]any, error) {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.UseNumber()
	var dst map[string]any
	if err := decoder.Decode(&dst); err != nil {
		return nil, err
	}
	if decoder.More() {
		return nil, errors.New("请求体必须是单个 JSON 对象")
	}
	if dst == nil {
		return nil, errors.New("请求体必须是 JSON 对象")
	}
	return dst, nil
}

func writeAdminError(w http.ResponseWriter, err error) {
	status := http.StatusBadRequest
	var typed *statusError
	if errors.As(err, &typed) && typed.Status > 0 {
		status = typed.Status
	}
	WriteJSON(w, status, map[string]any{"error": err.Error()})
}

func writeOpenAIError(w http.ResponseWriter, status int, message, code string) {
	WriteJSON(w, status, map[string]any{
		"error": map[string]any{
			"message": message,
			"type":    "api_error",
			"code":    code,
		},
	})
}

func writeAnthropicError(w http.ResponseWriter, status int, message, kind string) {
	WriteJSON(w, status, map[string]any{
		"type": "error",
		"error": map[string]any{
			"type":    kind,
			"message": message,
		},
	})
}

func splitSignedCookie(raw string) (value string, signature string, ok bool) {
	index := strings.IndexByte(raw, '.')
	if index <= 0 || index >= len(raw)-1 {
		return "", "", false
	}
	value = raw[:index]
	signature = raw[index+1:]
	return value, signature, true
}

func sessionKey(sid string) string {
	return "session:" + sid
}

func sessionTTL() time.Duration {
	return time.Duration(appcrypto.SessionTTLSeconds()) * time.Second
}

func finalizeContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 15*time.Second)
}
