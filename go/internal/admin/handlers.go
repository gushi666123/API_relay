package admin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"api-relay/internal/config"
	"api-relay/internal/relay"
)

func writeError(w http.ResponseWriter, err error) {
	relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
}

func readBody(r *http.Request) (map[string]any, error) {
	var body map[string]any
	if r.Body == nil {
		return map[string]any{}, nil
	}
	decoder := json.NewDecoder(r.Body)
	decoder.UseNumber()
	if err := decoder.Decode(&body); err != nil {
		return nil, err
	}
	if body == nil {
		body = map[string]any{}
	}
	return body, nil
}

func bodyString(body map[string]any, key string) string {
	if value, ok := body[key]; ok && value != nil {
		return strings.TrimSpace(fmt.Sprint(value))
	}
	return ""
}

func bodyBool(body map[string]any, key string) bool {
	value, ok := body[key]
	if !ok || value == nil {
		return false
	}
	switch v := value.(type) {
	case bool:
		return v
	case json.Number:
		n, _ := v.Int64()
		return n != 0
	case float64:
		return v != 0
	case string:
		return v == "1" || strings.EqualFold(v, "true")
	default:
		return false
	}
}

func bodyInt64(body map[string]any, key string) int64 {
	value, ok := body[key]
	if !ok || value == nil {
		return 0
	}
	switch v := value.(type) {
	case json.Number:
		n, _ := v.Int64()
		return n
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
		return n
	default:
		return 0
	}
}

func bodyAny(body map[string]any, key string) any {
	if value, ok := body[key]; ok {
		return value
	}
	return nil
}

func pathID(path, prefix, suffix string) (int64, error) {
	text := strings.TrimPrefix(path, prefix)
	if suffix != "" {
		text = strings.TrimSuffix(text, suffix)
	}
	text = strings.Trim(text, "/")
	id, err := strconv.ParseInt(text, 10, 64)
	if err != nil || id <= 0 {
		return 0, errors.New("ID 不正确")
	}
	return id, nil
}

func requireMethod(w http.ResponseWriter, r *http.Request, allowed string) bool {
	if r.Method == allowed {
		return true
	}
	w.Header().Set("Allow", allowed)
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	return false
}

func writeAdminLog(r *http.Request, input relay.AdminOperationLog) {
	app, err := relay.DefaultApp()
	if err != nil {
		return
	}
	session := relay.SessionFromContext(r.Context())
	adminID := session.AdminID
	if adminID > 0 {
		input.AdminID = &adminID
	}
	if strings.TrimSpace(input.AdminUsername) == "" {
		input.AdminUsername = session.Username
	}
	input.IP = r.RemoteAddr
	_ = app.CreateAdminOperationLog(context.Background(), input)
}

func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		session := relay.SessionFromContext(r.Context())
		if session.AdminID <= 0 {
			relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "未登录管理员后台"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func MeHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	hasAdmins, err := app.HasAdmins(r.Context())
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"loggedIn":         Boolean(session.AdminID > 0),
		"adminId":          nullableInt64(session.AdminID),
		"username":         nullableString(session.Username),
		"hasAdmins":        hasAdmins,
		"securityWarnings": config.SecurityWarnings(app.Config),
	})
}

func LoginHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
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
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入用户名和密码"})
		return
	}
	admin, err := app.VerifyAdmin(r.Context(), username, body.Password)
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if admin == nil {
		relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "用户名或密码错误"})
		return
	}
	session := relay.SessionFromContext(r.Context())
	session.AdminID = admin.ID
	session.Username = admin.Username
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"username": admin.Username,
	})
}

func LogoutHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	relay.ClearSession(relay.SessionFromContext(r.Context()))
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func UpdateProfileHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		relay.WriteJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	session := relay.SessionFromContext(r.Context())
	if session.AdminID <= 0 {
		relay.WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "未登录管理员后台"})
		return
	}
	var body struct {
		Username        string `json:"username"`
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := relay.DecodeJSONBody(w, r, &body); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体必须是合法 JSON"})
		return
	}
	if strings.TrimSpace(body.Username) == "" || body.CurrentPassword == "" {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": "用户名和当前密码不能为空"})
		return
	}
	if err := app.UpdateAdminProfile(
		r.Context(),
		session.AdminID,
		strings.TrimSpace(body.Username),
		body.CurrentPassword,
		body.NewPassword,
	); err != nil {
		relay.WriteJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	session.Username = strings.TrimSpace(body.Username)
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func DashboardHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	customerQuery := strings.TrimSpace(r.URL.Query().Get("customerQuery"))
	customers, err := app.SearchCustomers(r.Context(), customerQuery)
	if err != nil {
		writeError(w, err)
		return
	}
	models, err := app.ListModels(r.Context(), true)
	if err != nil {
		writeError(w, err)
		return
	}
	modelRows := adminModelRows(models)
	keys, err := app.ListAPIKeysForAdmin(r.Context(), 0)
	if err != nil {
		writeError(w, err)
		return
	}
	logs, err := app.ListCallLogs(r.Context(), 50)
	if err != nil {
		writeError(w, err)
		return
	}
	ledger, err := app.ListLedger(r.Context(), 0, 50)
	if err != nil {
		writeError(w, err)
		return
	}
	channels, err := app.ListUpstreamChannelsForAdmin(r.Context(), false)
	if err != nil {
		writeError(w, err)
		return
	}
	announcements, err := app.ListAnnouncements(r.Context(), true)
	if err != nil {
		writeError(w, err)
		return
	}
	feedback, err := app.ListClientFeedback(r.Context(), 100)
	if err != nil {
		writeError(w, err)
		return
	}
	rechargeRequests, err := app.ListRechargeRequests(r.Context(), 100)
	if err != nil {
		writeError(w, err)
		return
	}
	paymentSettings, err := app.GetPaymentSettings(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	channelMonitorSettings, err := app.GetChannelMonitorSettings(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	customerGroups, err := app.ListCustomerGroups(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	operationLogs, err := app.ListAdminOperationLogs(r.Context(), 80)
	if err != nil {
		writeError(w, err)
		return
	}
	stats, err := app.GetDashboardStats(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	modelStats, err := app.GetModelUsageStats(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	customerStats, err := app.GetCustomerUsageStats(r.Context(), customerQuery)
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{
		"stats":                  stats,
		"customers":              customers,
		"models":                 modelRows,
		"keys":                   keys,
		"logs":                   logs,
		"ledger":                 ledger,
		"modelStats":             modelStats,
		"customerStats":          customerStats,
		"operationLogs":          operationLogs,
		"channels":               channels,
		"announcements":          announcements,
		"feedback":               feedback,
		"rechargeRequests":       rechargeRequests,
		"paymentSettings":        paymentSettings,
		"channelMonitorSettings": channelMonitorSettings,
		"customerGroups":         customerGroups,
	})
}

func adminModelRows(models []relay.ModelConfig) []map[string]any {
	rows := make([]map[string]any, 0, len(models))
	for _, model := range models {
		rows = append(rows, map[string]any{
			"id":                                                       model.ID,
			"public_name":                                              model.PublicName,
			"upstream_name":                                            model.UpstreamName,
			"provider":                                                 model.Provider,
			"cache_hit_input_price_micro_cents_per_million":            model.CacheHitInputPriceMicroCentsPerMillion,
			"input_price_micro_cents_per_million":                      model.InputPriceMicroCentsPerMillion,
			"output_price_micro_cents_per_million":                     model.OutputPriceMicroCentsPerMillion,
			"upstream_cache_hit_input_cost_micro_cents_per_million":    model.UpstreamCacheHitInputCostMicroCentsPerMillion,
			"upstream_input_cost_micro_cents_per_million":              model.UpstreamInputCostMicroCentsPerMillion,
			"upstream_output_cost_micro_cents_per_million":             model.UpstreamOutputCostMicroCentsPerMillion,
			"cache_hit_input_price_yuan_per_million":                   adminMicroCentsToYuan(model.CacheHitInputPriceMicroCentsPerMillion),
			"input_price_yuan_per_million":                             adminMicroCentsToYuan(model.InputPriceMicroCentsPerMillion),
			"output_price_yuan_per_million":                            adminMicroCentsToYuan(model.OutputPriceMicroCentsPerMillion),
			"upstream_cache_hit_input_cost_yuan_per_million":           adminMicroCentsToYuan(model.UpstreamCacheHitInputCostMicroCentsPerMillion),
			"upstream_input_cost_yuan_per_million":                     adminMicroCentsToYuan(model.UpstreamInputCostMicroCentsPerMillion),
			"upstream_output_cost_yuan_per_million":                    adminMicroCentsToYuan(model.UpstreamOutputCostMicroCentsPerMillion),
			"is_active":                                                model.IsActive,
			"created_at":                                               model.CreatedAt,
			"updated_at":                                               model.UpdatedAt,
			"deleted_at":                                               model.DeletedAt,
		})
	}
	return rows
}

func adminMicroCentsToYuan(microCents int64) string {
	return fmt.Sprintf("%.6f", float64(microCents)/1_000_000)
}

func CustomersHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	customer, err := app.CreateCustomerWithOptions(r.Context(), relay.CreateCustomerInput{
		Name:          bodyString(body, "name"),
		LoginUsername: bodyString(body, "loginUsername"),
		LoginPassword: bodyString(body, "loginPassword"),
		GroupID:       bodyInt64(body, "groupId"),
	})
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"customer": customer})
}

func CustomerGroupsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	group, err := app.UpsertCustomerGroup(r.Context(), bodyInt64(body, "id"), bodyString(body, "name"), bodyAny(body, "priceMultiplier"), bodyBool(body, "isDefault"))
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "group": group})
}

func CustomerItemHandler(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if strings.HasSuffix(path, "/detail") {
		if !requireMethod(w, r, http.MethodGet) {
			return
		}
	} else if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	switch {
	case strings.HasSuffix(path, "/detail"):
		id, err := pathID(path, "/api/customers/", "/detail")
		if err != nil {
			writeError(w, err)
			return
		}
		summary, err := app.GetCustomerSummary(r.Context(), id)
		if err != nil {
			writeError(w, err)
			return
		}
		if summary == nil {
			relay.WriteJSON(w, http.StatusNotFound, map[string]any{"error": "客户不存在"})
			return
		}
		keys, _ := app.ListAPIKeysForAdmin(r.Context(), id)
		logs, _ := app.ListCallLogsByCustomer(r.Context(), id, 100)
		ledger, _ := app.ListLedger(r.Context(), id, 100)
		relay.WriteJSON(w, http.StatusOK, map[string]any{
			"customer": summary.Customer,
			"usage":    summary.Usage,
			"finance":  summary.Finance,
			"keyStats": summary.KeyStats,
			"keys":     keys,
			"logs":     logs,
			"ledger":   ledger,
		})
	case strings.HasSuffix(path, "/toggle"):
		id, err := pathID(path, "/api/customers/", "/toggle")
		if err != nil {
			writeError(w, err)
			return
		}
		customer, err := app.GetCustomer(r.Context(), id)
		if err != nil {
			writeError(w, err)
			return
		}
		if customer == nil {
			relay.WriteJSON(w, http.StatusNotFound, map[string]any{"error": "客户不存在"})
			return
		}
		err = app.SetCustomerActive(r.Context(), id, customer.IsActive == 0)
		if err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	case strings.HasSuffix(path, "/delete"):
		id, err := pathID(path, "/api/customers/", "/delete")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.DeleteCustomer(r.Context(), id); err != nil {
			if err.Error() == "客户不存在" {
				relay.WriteJSON(w, http.StatusNotFound, map[string]any{"error": err.Error()})
				return
			}
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	case strings.HasSuffix(path, "/group"):
		id, err := pathID(path, "/api/customers/", "/group")
		if err != nil {
			writeError(w, err)
			return
		}
		body, _ := readBody(r)
		customer, err := app.SetCustomerGroup(r.Context(), id, bodyInt64(body, "groupId"))
		if err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "customer": customer})
	case strings.HasSuffix(path, "/login/freeze"):
		id, err := pathID(path, "/api/customers/", "/login/freeze")
		if err != nil {
			writeError(w, err)
			return
		}
		body, _ := readBody(r)
		if err := app.SetCustomerLoginFrozen(r.Context(), id, bodyBool(body, "frozen")); err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	case strings.HasSuffix(path, "/login"):
		id, err := pathID(path, "/api/customers/", "/login")
		if err != nil {
			writeError(w, err)
			return
		}
		body, _ := readBody(r)
		if err := app.SetCustomerLogin(r.Context(), id, bodyString(body, "loginUsername"), bodyString(body, "loginPassword")); err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	case strings.HasSuffix(path, "/recharge"):
		id, err := pathID(path, "/api/customers/", "/recharge")
		if err != nil {
			writeError(w, err)
			return
		}
		body, _ := readBody(r)
		if err := app.AddBalance(r.Context(), id, bodyAny(body, "amount"), bodyString(body, "note")); err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	case strings.HasSuffix(path, "/keys"):
		id, err := pathID(path, "/api/customers/", "/keys")
		if err != nil {
			writeError(w, err)
			return
		}
		body, _ := readBody(r)
		name := bodyString(body, "name")
		if name == "" {
			name = "默认 Key"
		}
		result, err := app.CreateCustomerAPIKey(r.Context(), id, name, relay.CreateCustomerAPIKeyOptions{})
		if err != nil {
			writeError(w, err)
			return
		}
		relay.WriteJSON(w, http.StatusOK, result)
	default:
		http.NotFound(w, r)
	}
}

func KeyItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	path := r.URL.Path
	body, _ := readBody(r)
	switch {
	case strings.HasSuffix(path, "/toggle"):
		id, err := pathID(path, "/api/keys/", "/toggle")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.SetAPIKeyActive(r.Context(), id, bodyBool(body, "active")); err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(path, "/delete"):
		id, err := pathID(path, "/api/keys/", "/delete")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.DeleteAPIKey(r.Context(), id); err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(path, "/rename"):
		id, err := pathID(path, "/api/keys/", "/rename")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.RenameAPIKey(r.Context(), id, bodyString(body, "name")); err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(path, "/rate-limit"):
		id, err := pathID(path, "/api/keys/", "/rate-limit")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.UpdateAPIKeyRateLimit(r.Context(), id, bodyInt64(body, "rateLimitPerMinute")); err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(path, "/limits"):
		id, err := pathID(path, "/api/keys/", "/limits")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.UpdateAPIKeyLimits(r.Context(), relay.UpdateCustomerAPIKeyInput{
			ID:               id,
			DailyQuotaYuan:   bodyAny(body, "dailyQuotaYuan"),
			MonthlyQuotaYuan: bodyAny(body, "monthlyQuotaYuan"),
			TotalQuotaYuan:   bodyAny(body, "totalQuotaYuan"),
			AllowedModels:    bodyString(body, "allowedModels"),
			MaxTokensLimit:   bodyInt64(body, "maxTokensLimit"),
		}); err != nil {
			writeError(w, err)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func ModelsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	err = app.UpsertModel(r.Context(), relay.UpsertModelInput{
		PublicName:                    bodyString(body, "publicName"),
		UpstreamName:                  bodyString(body, "upstreamName"),
		Provider:                      bodyString(body, "provider"),
		CacheHitInputPriceYuan:        bodyAny(body, "cacheHitInputPriceYuan"),
		InputPriceYuan:                bodyAny(body, "inputPriceYuan"),
		OutputPriceYuan:               bodyAny(body, "outputPriceYuan"),
		UpstreamCacheHitInputCostYuan: bodyAny(body, "upstreamCacheHitInputCostYuan"),
		UpstreamInputCostYuan:         bodyAny(body, "upstreamInputCostYuan"),
		UpstreamOutputCostYuan:        bodyAny(body, "upstreamOutputCostYuan"),
		IsActive:                      bodyBool(body, "isActive"),
	})
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func ModelItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	if !strings.HasSuffix(r.URL.Path, "/delete") {
		http.NotFound(w, r)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	id, err := pathID(r.URL.Path, "/api/models/", "/delete")
	if err != nil {
		writeError(w, err)
		return
	}
	result, err := app.DeleteModel(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "mode": result.Mode})
}

func AnnouncementsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	announcement, err := app.CreateAnnouncement(r.Context(), bodyString(body, "title"), bodyString(body, "content"), bodyBool(body, "isActive"))
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "announcement": announcement})
}

func AnnouncementItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, _ := readBody(r)
	switch {
	case strings.HasSuffix(r.URL.Path, "/toggle"):
		id, err := pathID(r.URL.Path, "/api/announcements/", "/toggle")
		if err != nil {
			writeError(w, err)
			return
		}
		err = app.SetAnnouncementActive(r.Context(), id, bodyBool(body, "active"))
		if err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(r.URL.Path, "/delete"):
		id, err := pathID(r.URL.Path, "/api/announcements/", "/delete")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.DeleteAnnouncement(r.Context(), id); err != nil {
			writeError(w, err)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func FeedbackItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	if !strings.HasSuffix(r.URL.Path, "/status") {
		http.NotFound(w, r)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, _ := readBody(r)
	id, err := pathID(r.URL.Path, "/api/feedback/", "/status")
	if err != nil {
		writeError(w, err)
		return
	}
	if err := app.SetClientFeedbackStatus(r.Context(), id, bodyString(body, "status")); err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func RechargeRequestItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	if !strings.HasSuffix(r.URL.Path, "/status") {
		http.NotFound(w, r)
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, _ := readBody(r)
	id, err := pathID(r.URL.Path, "/api/recharge-requests/", "/status")
	if err != nil {
		writeError(w, err)
		return
	}
	session := relay.SessionFromContext(r.Context())
	if err := app.ReviewRechargeRequest(r.Context(), id, bodyString(body, "status"), session.Username, bodyString(body, "adminNote")); err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func PaymentSettingsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	settings, err := app.UpdatePaymentSettings(
		r.Context(),
		bodyString(body, "method"),
		bodyString(body, "payeeName"),
		bodyString(body, "accountInfo"),
		bodyString(body, "qrImageUrl"),
		bodyString(body, "instructions"),
		bodyAny(body, "minRechargeYuan"),
		bodyBool(body, "isActive"),
	)
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "settings": settings})
}

func ChannelMonitorSettingsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	settings, err := app.UpdateChannelMonitorSettings(r.Context(), bodyBool(body, "enabled"), bodyInt64(body, "intervalMinutes"))
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "settings": settings})
}

func ChannelsHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, err := readBody(r)
	if err != nil {
		writeError(w, err)
		return
	}
	channel, err := app.UpsertUpstreamChannel(r.Context(), relay.UpsertUpstreamChannelInput{
		ID:       bodyInt64(body, "id"),
		Name:     bodyString(body, "name"),
		Provider: bodyString(body, "provider"),
		Protocol: bodyString(body, "protocol"),
		BaseURL:  bodyString(body, "baseUrl"),
		APIKey:   bodyString(body, "apiKey"),
		Models:   bodyString(body, "models"),
		Priority: bodyInt64(body, "priority"),
		IsActive: bodyBool(body, "isActive"),
	})
	if err != nil {
		writeError(w, err)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": channel})
}

func ChannelItemHandler(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	app, err := relay.DefaultApp()
	if err != nil {
		writeError(w, err)
		return
	}
	body, _ := readBody(r)
	switch {
	case strings.HasSuffix(r.URL.Path, "/toggle"):
		id, err := pathID(r.URL.Path, "/api/channels/", "/toggle")
		if err != nil {
			writeError(w, err)
			return
		}
		err = app.SetUpstreamChannelActive(r.Context(), id, bodyBool(body, "active"))
		if err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(r.URL.Path, "/delete"):
		id, err := pathID(r.URL.Path, "/api/channels/", "/delete")
		if err != nil {
			writeError(w, err)
			return
		}
		if err := app.DeleteUpstreamChannel(r.Context(), id); err != nil {
			writeError(w, err)
			return
		}
	case strings.HasSuffix(r.URL.Path, "/test"):
		id, err := pathID(r.URL.Path, "/api/channels/", "/test")
		if err != nil {
			writeError(w, err)
			return
		}
		channel, err := app.GetUpstreamChannel(r.Context(), id)
		if err != nil {
			writeError(w, err)
			return
		}
		if channel == nil {
			relay.WriteJSON(w, http.StatusNotFound, map[string]any{"error": "渠道不存在"})
			return
		}
		result := app.TestUpstreamChannel(r.Context(), *channel)
		writeAdminLog(r, relay.AdminOperationLog{
			Action:     "test_upstream_channel",
			TargetType: "upstream_channel",
			TargetID:   &id,
			Details:    fmt.Sprintf("渠道：%s，%s", channel.Name, result.Message),
		})
		if !result.OK {
			relay.WriteJSON(w, http.StatusBadGateway, map[string]any{"error": result.Message})
			return
		}
		relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "message": result.Message})
		return
	case strings.HasSuffix(r.URL.Path, "/test-all"):
		summary, err := app.TestAllActiveUpstreamChannels(r.Context(), false)
		if err != nil {
			writeError(w, err)
			return
		}
		for _, item := range summary.Results {
			targetID := item.ID
			writeAdminLog(r, relay.AdminOperationLog{
				Action:     "test_upstream_channel",
				TargetType: "upstream_channel",
				TargetID:   &targetID,
				Details:    fmt.Sprintf("渠道：%s，%s", item.Name, item.Message),
			})
		}
		writeAdminLog(r, relay.AdminOperationLog{
			Action:     "test_all_upstream_channels",
			TargetType: "upstream_channel",
			Details:    fmt.Sprintf("测试启用渠道 %d 个，成功 %d 个，失败 %d 个", summary.Total, summary.Succeeded, summary.Failed),
		})
		relay.WriteJSON(w, http.StatusOK, summary)
		return
	default:
		http.NotFound(w, r)
		return
	}
	relay.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func nullableInt64(value int64) any {
	if value <= 0 {
		return nil
	}
	return value
}

func nullableString(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}

func Boolean(value bool) bool {
	return value
}
