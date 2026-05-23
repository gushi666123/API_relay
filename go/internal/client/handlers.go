package client

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strconv"
	"strings"
	"time"

	appcrypto "api-relay/internal/crypto"
	"api-relay/internal/relay"
)

func MeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	var customer any
	loggedIn := false
	if session.CustomerID > 0 {
		customer, err = app.GetCustomer(r.Context(), session.CustomerID)
		if err != nil {
			relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		if current, ok := customer.(*relay.Customer); ok && current != nil {
			loggedIn = current.IsActive != 0 && current.LoginFrozen == 0 && current.LoginUsername != ""
			customer = current
		}
	}
	if !loggedIn {
		customer = nil
	}
	var customerID any
	var name any
	var username any
	if current, ok := customer.(*relay.Customer); ok && current != nil {
		customerID = current.ID
		name = current.Name
		username = nullableString(current.LoginUsername)
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"loggedIn":   loggedIn,
		"customerId": customerID,
		"name":       name,
		"username":   username,
	})
}

func LoginHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	username := strings.TrimSpace(body.Username)
	if username == "" || body.Password == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入客户账号和密码"})
		return
	}
	customer, err := app.VerifyCustomerLogin(r.Context(), username, body.Password)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if customer == nil {
		relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "客户账号或密码错误"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	session.CustomerID = customer.ID
	session.CustomerUsername = customer.LoginUsername
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"name":     customer.Name,
		"username": customer.LoginUsername,
	})
}

func RegisterHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	var body struct {
		Email    string `json:"email"`
		Username string `json:"username"`
		Code     string `json:"code"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	email := normalizeRegisterEmail(firstNonEmpty(body.Email, body.Username))
	code := strings.TrimSpace(body.Code)
	session := relay.SessionFromContext(r.Context())
	if email == "" || code == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入邮箱和验证码"})
		return
	}
	if session.RegisterEmail == "" || session.RegisterPasswordHash == "" || session.RegisterCodeHash == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请先获取邮箱验证码"})
		return
	}
	if email != session.RegisterEmail {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "邮箱与验证码不匹配"})
		return
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, session.RegisterExpiresAt)
	if err != nil || time.Now().UTC().After(expiresAt) {
		clearRegisterSession(session)
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "验证码已过期，请重新获取"})
		return
	}
	if !verifyRegisterCode(email, code, session.RegisterCodeHash, app.Config.AdminSessionSecret) {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "验证码不正确"})
		return
	}
	existing, err := app.GetCustomerByLoginUsername(r.Context(), email)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if existing != nil {
		clearRegisterSession(session)
		relay.WriteJSON(w, http.StatusConflict, map[string]any{"error": "邮箱已注册，请直接登录"})
		return
	}
	name := strings.TrimSpace(session.RegisterName)
	if name == "" {
		name = email
	}
	customer, err := app.CreateCustomerWithOptions(r.Context(), relay.CreateCustomerInput{
		Name:              name,
		LoginUsername:     email,
		LoginPasswordHash: session.RegisterPasswordHash,
		GroupID:           1,
		EmailVerified:     1,
	})
	if err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	session.CustomerID = customer.ID
	session.CustomerUsername = customer.LoginUsername
	clearRegisterSession(session)
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"loggedIn":   true,
		"customerId": customer.ID,
		"name":       customer.Name,
		"username":   customer.LoginUsername,
	})
}

func RegisterSendCodeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	smtpHost, smtpPort := resolveSMTPServer(app.Config.SMTPHost, app.Config.SMTPPort, app.Config.SMTPUsername)
	if smtpHost == "" || strings.TrimSpace(app.Config.SMTPUsername) == "" || strings.TrimSpace(app.Config.SMTPPassword) == "" {
		relay.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "邮箱验证码服务未配置，请联系管理员配置 SMTP_USERNAME 和 SMTP_PASSWORD"})
		return
	}
	var body struct {
		Name            string `json:"name"`
		Email           string `json:"email"`
		Username        string `json:"username"`
		Password        string `json:"password"`
		ConfirmPassword string `json:"confirmPassword"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	email := normalizeRegisterEmail(firstNonEmpty(body.Email, body.Username))
	name := strings.TrimSpace(body.Name)
	if name == "" {
		name = email
	}
	if email == "" || body.Password == "" || body.ConfirmPassword == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入邮箱、密码和确认密码"})
		return
	}
	addr, err := mail.ParseAddress(email)
	if err != nil || strings.TrimSpace(addr.Address) != email {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "邮箱格式不正确"})
		return
	}
	if body.Password != body.ConfirmPassword {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "两次输入的密码不一致"})
		return
	}
	if len(body.Password) < 6 {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "客户登录密码至少 6 位"})
		return
	}
	existing, err := app.GetCustomerByLoginUsername(r.Context(), email)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if existing != nil {
		relay.WriteJSON(w, http.StatusConflict, map[string]any{"error": "邮箱已注册，请直接登录"})
		return
	}
	passwordHash, err := appcrypto.HashPassword(body.Password)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": "密码处理失败"})
		return
	}
	code, err := newRegisterCode()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": "验证码生成失败"})
		return
	}
	if err := sendRegisterCodeEmail(smtpHost, smtpPort, app.Config.SMTPUsername, app.Config.SMTPPassword, app.Config.SMTPFrom, email, code); err != nil {
		relay.WriteJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	session.RegisterEmail = email
	session.RegisterName = name
	session.RegisterPasswordHash = passwordHash
	session.RegisterCodeHash = hashRegisterCode(email, code, app.Config.AdminSessionSecret)
	session.RegisterExpiresAt = time.Now().UTC().Add(10 * time.Minute).Format(time.RFC3339Nano)
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"sent":    true,
		"email":   email,
		"message": "验证码已发送，请在 10 分钟内完成注册",
	})
}

func GitHubOAuthStartHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if strings.TrimSpace(app.Config.GitHubClientID) == "" || strings.TrimSpace(app.Config.GitHubClientSecret) == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "GitHub OAuth 未配置，请设置 GITHUB_CLIENT_ID 和 GITHUB_CLIENT_SECRET"})
		return
	}
	state, err := newOAuthState()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": "OAuth 初始化失败"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	session.OAuthState = state
	session.OAuthRedirectTo = cleanOAuthRedirect(r.URL.Query().Get("redirectTo"))

	values := url.Values{}
	values.Set("client_id", app.Config.GitHubClientID)
	values.Set("redirect_uri", githubCallbackURL(app.Config.GitHubOAuthCallbackURL, r))
	values.Set("scope", "read:user user:email")
	values.Set("state", state)
	http.Redirect(w, r, "https://github.com/login/oauth/authorize?"+values.Encode(), http.StatusFound)
}

func GitHubOAuthCallbackHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	if session.OAuthState == "" || r.URL.Query().Get("state") != session.OAuthState {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "GitHub OAuth state 无效，请重新尝试"})
		return
	}
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	if code == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "GitHub OAuth 缺少 code"})
		return
	}
	token, err := exchangeGitHubCode(app.Config.GitHubClientID, app.Config.GitHubClientSecret, githubCallbackURL(app.Config.GitHubOAuthCallbackURL, r), code)
	if err != nil {
		relay.WriteJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	ghUser, err := fetchGitHubUser(token)
	if err != nil {
		relay.WriteJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	username := fmt.Sprintf("github_%d", ghUser.ID)
	customer, err := app.GetCustomerByLoginUsername(r.Context(), username)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if customer == nil {
		name := strings.TrimSpace(ghUser.Name)
		if name == "" {
			name = strings.TrimSpace(ghUser.Login)
		}
		if name == "" {
			name = username
		}
		customer, err = app.CreateCustomerWithOptions(r.Context(), relay.CreateCustomerInput{
			Name:          name,
			LoginUsername: username,
			GroupID:       1,
		})
		if err != nil {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
	}
	session.CustomerID = customer.ID
	session.CustomerUsername = customer.LoginUsername
	session.OAuthState = ""
	redirectTo := session.OAuthRedirectTo
	session.OAuthRedirectTo = ""
	if redirectTo == "" {
		redirectTo = "/client/"
	}
	http.Redirect(w, r, redirectTo, http.StatusFound)
}

type githubTokenResponse struct {
	AccessToken string `json:"access_token"`
	Error       string `json:"error"`
	Description string `json:"error_description"`
}

type githubUserResponse struct {
	ID    int64  `json:"id"`
	Login string `json:"login"`
	Name  string `json:"name"`
}

func newOAuthState() (string, error) {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func normalizeRegisterEmail(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func newRegisterCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func hashRegisterCode(email, code, secret string) string {
	sum := sha256.Sum256([]byte(normalizeRegisterEmail(email) + ":" + strings.TrimSpace(code) + ":" + secret))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func verifyRegisterCode(email, code, storedHash, secret string) bool {
	candidate := hashRegisterCode(email, code, secret)
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(storedHash)) == 1
}

func clearRegisterSession(session *relay.Session) {
	session.RegisterEmail = ""
	session.RegisterName = ""
	session.RegisterPasswordHash = ""
	session.RegisterCodeHash = ""
	session.RegisterExpiresAt = ""
}

func resolveSMTPServer(configuredHost string, configuredPort int, username string) (string, int) {
	host := strings.TrimSpace(configuredHost)
	port := configuredPort
	if port <= 0 {
		port = 587
	}
	if host != "" {
		return host, port
	}
	addr, err := mail.ParseAddress(strings.TrimSpace(username))
	if err != nil {
		return "", port
	}
	parts := strings.Split(strings.ToLower(addr.Address), "@")
	if len(parts) != 2 {
		return "", port
	}
	switch parts[1] {
	case "qq.com", "foxmail.com":
		return "smtp.qq.com", port
	case "163.com":
		return "smtp.163.com", port
	case "126.com":
		return "smtp.126.com", port
	case "yeah.net":
		return "smtp.yeah.net", port
	case "gmail.com", "googlemail.com":
		return "smtp.gmail.com", port
	case "outlook.com", "hotmail.com", "live.com":
		return "smtp-mail.outlook.com", port
	case "icloud.com", "me.com", "mac.com":
		return "smtp.mail.me.com", port
	case "sina.com", "sina.cn":
		return "smtp.sina.com", port
	case "sohu.com":
		return "smtp.sohu.com", port
	case "aliyun.com":
		return "smtp.aliyun.com", port
	default:
		return "", port
	}
}

func sendRegisterCodeEmail(host string, port int, username, password, from, to, code string) error {
	from = strings.TrimSpace(from)
	if from == "" {
		from = strings.TrimSpace(username)
	}
	if from == "" {
		return fmt.Errorf("邮箱验证码服务未配置发件人")
	}
	host = strings.TrimSpace(host)
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	auth := smtp.PlainAuth("", username, password, host)
	subject := base64.StdEncoding.EncodeToString([]byte("neime api 邮箱验证码"))
	body := strings.Join([]string{
		"你的邮箱验证码是：" + code,
		"",
		"验证码 10 分钟内有效。若不是你本人操作，请忽略这封邮件。",
	}, "\r\n")
	message := strings.Join([]string{
		"From: " + from,
		"To: " + to,
		"Subject: =?UTF-8?B?" + subject + "?=",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"",
		body,
	}, "\r\n")
	var err error
	if port == 465 {
		err = sendSMTPSMail(addr, host, auth, from, to, []byte(message))
	} else {
		err = smtp.SendMail(addr, auth, from, []string{to}, []byte(message))
	}
	if err != nil {
		return fmt.Errorf("验证码邮件发送失败：%w", err)
	}
	return nil
}

func sendSMTPSMail(addr, host string, auth smtp.Auth, from, to string, message []byte) error {
	conn, err := tls.Dial("tcp", addr, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	if err != nil {
		return err
	}
	defer conn.Close()
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer client.Close()
	if err := client.Auth(auth); err != nil {
		return err
	}
	if err := client.Mail(from); err != nil {
		return err
	}
	if err := client.Rcpt(to); err != nil {
		return err
	}
	writer, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := writer.Write(message); err != nil {
		_ = writer.Close()
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	return client.Quit()
}

func cleanOAuthRedirect(value string) string {
	if value == "" {
		return "/client/"
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.IsAbs() || !strings.HasPrefix(parsed.Path, "/") {
		return "/client/"
	}
	return parsed.RequestURI()
}

func githubCallbackURL(configured string, r *http.Request) string {
	if strings.TrimSpace(configured) != "" {
		return strings.TrimSpace(configured)
	}
	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	host := r.Host
	if forwardedHost := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); forwardedHost != "" {
		host = forwardedHost
	}
	return scheme + "://" + host + "/client/api/oauth/github/callback"
}

func exchangeGitHubCode(clientID, clientSecret, redirectURI, code string) (string, error) {
	body, _ := json.Marshal(map[string]string{
		"client_id":     clientID,
		"client_secret": clientSecret,
		"code":          code,
		"redirect_uri":  redirectURI,
	})
	req, err := http.NewRequest(http.MethodPost, "https://github.com/login/oauth/access_token", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("GitHub token 请求失败：%w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var data githubTokenResponse
	if err := json.Unmarshal(raw, &data); err != nil {
		return "", fmt.Errorf("GitHub token 响应解析失败")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || data.AccessToken == "" {
		msg := data.Description
		if msg == "" {
			msg = data.Error
		}
		if msg == "" {
			msg = resp.Status
		}
		return "", fmt.Errorf("GitHub token 获取失败：%s", msg)
	}
	return data.AccessToken, nil
}

func fetchGitHubUser(token string) (*githubUserResponse, error) {
	req, err := http.NewRequest(http.MethodGet, "https://api.github.com/user", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("GitHub 用户信息请求失败：%w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("GitHub 用户信息获取失败：%s", resp.Status)
	}
	var data githubUserResponse
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, fmt.Errorf("GitHub 用户信息解析失败")
	}
	if data.ID <= 0 {
		return nil, fmt.Errorf("GitHub 用户信息缺少 ID")
	}
	return &data, nil
}

func LogoutHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	session := relay.SessionFromContext(r.Context())
	session.CustomerID = 0
	session.CustomerUsername = ""
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func DashboardHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	summary, err := app.GetCustomerSummary(r.Context(), session.CustomerID)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if summary == nil {
		relay.WriteJSON(w, http.StatusNotFound, map[string]any{"error": "客户不存在"})
		return
	}
	keys, err := app.ListAPIKeysForCustomer(r.Context(), session.CustomerID)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	logs, err := app.ListCallLogsByCustomer(r.Context(), session.CustomerID, 100)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	ledger, err := app.ListLedger(r.Context(), session.CustomerID, 100)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	rechargeRequests, err := app.ListRechargeRequestsByCustomer(r.Context(), session.CustomerID, 50)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	paymentSettings, err := app.GetPaymentSettings(r.Context())
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	announcements, err := app.ListAnnouncements(r.Context(), false)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	feedback, err := app.ListClientFeedbackByCustomer(r.Context(), session.CustomerID, 20)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	models, err := app.ListModels(r.Context(), false)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	priceMultiplierBPS := summary.Customer.PriceMultiplierBPS
	if priceMultiplierBPS <= 0 {
		priceMultiplierBPS = 10000
	}
	modelRows := make([]map[string]any, 0, len(models))
	for _, model := range models {
		modelRows = append(modelRows, map[string]any{
			"id":            model.ID,
			"public_name":   model.PublicName,
			"upstream_name": model.UpstreamName,
			"provider":      model.Provider,
			"cache_hit_input_price_micro_cents_per_million": model.CacheHitInputPriceMicroCentsPerMillion,
			"input_price_micro_cents_per_million":           model.InputPriceMicroCentsPerMillion,
			"output_price_micro_cents_per_million":          model.OutputPriceMicroCentsPerMillion,
			"is_active":                                     model.IsActive,
			"created_at":                                    model.CreatedAt,
			"updated_at":                                    model.UpdatedAt,
			"deleted_at":                                    nullableString(model.DeletedAt),
			"cache_hit_input_price_yuan_per_million":        microCentsToYuan(applyPriceMultiplier(model.CacheHitInputPriceMicroCentsPerMillion, priceMultiplierBPS)),
			"input_price_yuan_per_million":                  microCentsToYuan(applyPriceMultiplier(model.InputPriceMicroCentsPerMillion, priceMultiplierBPS)),
			"output_price_yuan_per_million":                 microCentsToYuan(applyPriceMultiplier(model.OutputPriceMicroCentsPerMillion, priceMultiplierBPS)),
		})
	}

	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"customer": map[string]any{
			"id":                   summary.Customer.ID,
			"name":                 summary.Customer.Name,
			"group_id":             summary.Customer.GroupID,
			"group_name":           summary.Customer.GroupName,
			"price_multiplier_bps": summary.Customer.PriceMultiplierBPS,
			"login_username":       nullableString(summary.Customer.LoginUsername),
			"login_frozen":         summary.Customer.LoginFrozen,
			"last_login_at":        nullableString(summary.Customer.LastLoginAt),
			"balance_cents":        summary.Customer.BalanceCents,
			"frozen_cents":         summary.Customer.FrozenCents,
			"is_active":            summary.Customer.IsActive,
			"created_at":           summary.Customer.CreatedAt,
			"balance_yuan":         centsToYuan(summary.Customer.BalanceCents),
			"frozen_yuan":          centsToYuan(summary.Customer.FrozenCents),
		},
		"usage": map[string]any{
			"total_calls":              summary.Usage["total_calls"],
			"succeeded_calls":          summary.Usage["succeeded_calls"],
			"failed_calls":             summary.Usage["failed_calls"],
			"prompt_tokens":            summary.Usage["prompt_tokens"],
			"prompt_cache_hit_tokens":  summary.Usage["prompt_cache_hit_tokens"],
			"prompt_cache_miss_tokens": summary.Usage["prompt_cache_miss_tokens"],
			"completion_tokens":        summary.Usage["completion_tokens"],
			"total_tokens":             summary.Usage["total_tokens"],
			"total_cost_cents":         summary.Usage["total_cost_cents"],
			"cost_micro_cents":         summary.Usage["cost_micro_cents"],
			"total_cost_yuan":          centsToYuan(summary.Usage["total_cost_cents"]),
			"upstream_cost_yuan":       microCentsToYuan(summary.Usage["cost_micro_cents"]),
			"profit_yuan":              profitYuan(summary.Usage["total_cost_cents"], summary.Usage["cost_micro_cents"]),
			"profit_rate_percent":      profitRatePercent(summary.Usage["total_cost_cents"], summary.Usage["cost_micro_cents"]),
		},
		"finance": map[string]any{
			"total_recharge_cents": summary.Finance["total_recharge_cents"],
			"total_recharge_yuan":  centsToYuan(summary.Finance["total_recharge_cents"]),
		},
		"keyStats":         summary.KeyStats,
		"keys":             keys,
		"logs":             logs,
		"ledger":           ledger,
		"rechargeRequests": rechargeRequests,
		"paymentSettings":  paymentSettings,
		"announcements":    announcements,
		"feedback":         feedback,
		"models":           modelRows,
	})
}

func PasswordHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
		ConfirmPassword string `json:"confirmPassword"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	if body.CurrentPassword == "" || body.NewPassword == "" || body.ConfirmPassword == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "当前密码、新密码和确认密码都不能为空"})
		return
	}
	if body.NewPassword != body.ConfirmPassword {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "两次输入的新密码不一致"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	if err := app.UpdateCustomerPassword(r.Context(), session.CustomerID, body.CurrentPassword, body.NewPassword); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func KeysHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	var body struct {
		Name               string `json:"name"`
		AllowedModels      string `json:"allowedModels"`
		RateLimitPerMinute int64  `json:"rateLimitPerMinute"`
		DailyQuotaYuan     any    `json:"dailyQuotaYuan"`
		MonthlyQuotaYuan   any    `json:"monthlyQuotaYuan"`
		TotalQuotaYuan     any    `json:"totalQuotaYuan"`
		MaxTokensLimit     int64  `json:"maxTokensLimit"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	created, err := app.CreateCustomerAPIKey(r.Context(), session.CustomerID, body.Name, relay.CreateCustomerAPIKeyOptions{
		RateLimitPerMinute: body.RateLimitPerMinute,
		DailyQuotaYuan:     body.DailyQuotaYuan,
		MonthlyQuotaYuan:   body.MonthlyQuotaYuan,
		TotalQuotaYuan:     body.TotalQuotaYuan,
		AllowedModels:      body.AllowedModels,
		MaxTokensLimit:     body.MaxTokensLimit,
	})
	if err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"id":      created.ID,
		"apiKey":  created.APIKey,
		"preview": created.Preview,
	})
}

func KeyItemHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	path := strings.TrimPrefix(r.URL.Path, "/api/keys/")
	switch {
	case strings.HasSuffix(path, "/delete"):
		idText := strings.TrimSuffix(path, "/delete")
		id, err := strconv.ParseInt(strings.Trim(idText, "/"), 10, 64)
		if err != nil || id <= 0 {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "Key ID 不正确"})
			return
		}
		if err := app.DeleteCustomerAPIKey(r.Context(), id, session.CustomerID); err != nil {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		id, err := strconv.ParseInt(strings.Trim(path, "/"), 10, 64)
		if err != nil || id <= 0 {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "Key ID 不正确"})
			return
		}
		var body struct {
			Name               string `json:"name"`
			AllowedModels      string `json:"allowedModels"`
			RateLimitPerMinute int64  `json:"rateLimitPerMinute"`
			DailyQuotaYuan     any    `json:"dailyQuotaYuan"`
			MonthlyQuotaYuan   any    `json:"monthlyQuotaYuan"`
			TotalQuotaYuan     any    `json:"totalQuotaYuan"`
			MaxTokensLimit     int64  `json:"maxTokensLimit"`
		}
		if err := relay.DecodeJSONBody(w, r, &body); err != nil {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
			return
		}
		if err := app.UpdateCustomerAPIKey(r.Context(), relay.UpdateCustomerAPIKeyInput{
			ID:                 id,
			CustomerID:         session.CustomerID,
			Name:               body.Name,
			RateLimitPerMinute: body.RateLimitPerMinute,
			DailyQuotaYuan:     body.DailyQuotaYuan,
			MonthlyQuotaYuan:   body.MonthlyQuotaYuan,
			TotalQuotaYuan:     body.TotalQuotaYuan,
			AllowedModels:      body.AllowedModels,
			MaxTokensLimit:     body.MaxTokensLimit,
		}); err != nil {
			relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func RechargeRequestsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	var body struct {
		Amount any    `json:"amount"`
		Note   string `json:"note"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	request, err := app.CreateRechargeRequest(r.Context(), session.CustomerID, body.Amount, body.Note)
	if err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "request": request})
}

func FeedbackHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	var body struct {
		Type    string `json:"type"`
		Subject string `json:"subject"`
		Content string `json:"content"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	feedback, err := app.CreateClientFeedback(r.Context(), session.CustomerID, body.Type, body.Subject, body.Content)
	if err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "feedback": feedback})
}

func FeedbackItemHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/feedback/")
	if !strings.HasSuffix(path, "/delete") {
		http.NotFound(w, r)
		return
	}
	idText := strings.TrimSuffix(path, "/delete")
	id, err := strconv.ParseInt(strings.Trim(idText, "/"), 10, 64)
	if err != nil || id <= 0 {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "反馈 ID 不正确"})
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	if err := app.DeleteClientFeedbackByCustomer(r.Context(), id, session.CustomerID); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func centsToYuan(cents int64) string {
	return fmt.Sprintf("%.2f", float64(cents)/100)
}

func microCentsToYuan(microCents int64) string {
	return fmt.Sprintf("%.6f", float64(microCents)/1_000_000)
}

func profitYuan(revenueCents, costMicroCents int64) string {
	return fmt.Sprintf("%.6f", float64(revenueCents)/100-float64(costMicroCents)/1_000_000)
}

func profitRatePercent(revenueCents, costMicroCents int64) any {
	if revenueCents <= 0 {
		return nil
	}
	revenueYuan := float64(revenueCents) / 100
	profit := revenueYuan - float64(costMicroCents)/1_000_000
	return fmt.Sprintf("%.2f", profit/revenueYuan*100)
}

func applyPriceMultiplier(value, bps int64) int64 {
	return int64(math.Ceil(float64(value) * float64(bps) / 10000))
}

func nullableString(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}
