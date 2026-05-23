package relay

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	appcrypto "api-relay/internal/crypto"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var customerLoginUsernamePattern = regexp.MustCompile(`^[A-Za-z0-9_.+@-]{3,254}$`)
var providerPattern = regexp.MustCompile(`^[a-z0-9_-]{2,32}$`)

const upstreamChannelKeyUnavailableMessage = "旧 Key 无法恢复，需要重新输入并保存"

const customerSelectSQL = `
  SELECT
    customers.id,
    customers.name,
    customers.group_id,
    COALESCE(customer_groups.name, '默认分组') AS group_name,
    COALESCE(customer_groups.price_multiplier_bps, 10000) AS price_multiplier_bps,
    COALESCE(customers.login_username, '') AS login_username,
    COALESCE(customers.login_password_hash, '') AS login_password_hash,
    customers.login_frozen,
    customers.email_verified,
    COALESCE(customers.email_verification_token, '') AS email_verification_token,
    COALESCE(customers.email_verification_expires_at, '') AS email_verification_expires_at,
    COALESCE(customers.last_login_at, '') AS last_login_at,
    customers.balance_cents,
    customers.frozen_cents,
    customers.is_active,
    customers.created_at
  FROM customers
  LEFT JOIN customer_groups ON customer_groups.id = customers.group_id
`

const customerForUpdateSelectSQL = `
  SELECT
    customers.id,
    customers.name,
    customers.group_id,
    COALESCE((SELECT name FROM customer_groups WHERE id = customers.group_id), '默认分组') AS group_name,
    COALESCE((SELECT price_multiplier_bps FROM customer_groups WHERE id = customers.group_id), 10000) AS price_multiplier_bps,
    COALESCE(customers.login_username, '') AS login_username,
    COALESCE(customers.login_password_hash, '') AS login_password_hash,
    customers.login_frozen,
    customers.email_verified,
    COALESCE(customers.email_verification_token, '') AS email_verification_token,
    COALESCE(customers.email_verification_expires_at, '') AS email_verification_expires_at,
    COALESCE(customers.last_login_at, '') AS last_login_at,
    customers.balance_cents,
    customers.frozen_cents,
    customers.is_active,
    customers.created_at
  FROM customers
`

const modelConfigSelectSQL = `
  SELECT
    id,
    public_name,
    upstream_name,
    provider,
    cache_hit_input_price_micro_cents_per_million,
    input_price_micro_cents_per_million,
    output_price_micro_cents_per_million,
    upstream_cache_hit_input_cost_micro_cents_per_million,
    upstream_input_cost_micro_cents_per_million,
    upstream_output_cost_micro_cents_per_million,
    is_active,
    created_at,
    updated_at,
    COALESCE(deleted_at, '') AS deleted_at
  FROM model_configs
`

const apiKeySelectSQL = `
  SELECT
    id,
    customer_id,
    name,
    key_hash,
    key_preview,
    COALESCE(encrypted_key, '') AS encrypted_key,
    rate_limit_per_minute,
    daily_quota_cents,
    monthly_quota_cents,
    total_quota_cents,
    COALESCE(allowed_models, '') AS allowed_models,
    max_tokens_limit,
    is_active,
    created_at,
    COALESCE(last_used_at, '') AS last_used_at,
    COALESCE(deleted_at, '') AS deleted_at
  FROM api_keys
`

const upstreamChannelSelectSQL = `
  SELECT
    id,
    name,
    provider,
    protocol,
    base_url,
    COALESCE(encrypted_api_key, '') AS encrypted_api_key,
    COALESCE(api_key_preview, '') AS api_key_preview,
    COALESCE(models, '') AS models,
    priority,
    is_active,
    COALESCE(last_test_at, '') AS last_test_at,
    COALESCE(last_test_status, '') AS last_test_status,
    COALESCE(last_test_message, '') AS last_test_message,
    consecutive_failures,
    COALESCE(cooldown_until, '') AS cooldown_until,
    in_flight,
    total_requests,
    total_failures,
    total_timeouts,
    avg_latency_ms,
    last_latency_ms,
    created_at,
    updated_at,
    COALESCE(deleted_at, '') AS deleted_at
  FROM upstream_channels
`

const upstreamCostSQL = `
  CAST((
    (
      COALESCE(call_logs.prompt_cache_hit_tokens, 0) *
        model_configs.upstream_cache_hit_input_cost_micro_cents_per_million +
      COALESCE(
        call_logs.prompt_cache_miss_tokens,
        call_logs.prompt_tokens,
        0
      ) * model_configs.upstream_input_cost_micro_cents_per_million +
      COALESCE(call_logs.completion_tokens, 0) *
        model_configs.upstream_output_cost_micro_cents_per_million
    ) + 999999
  ) / 1000000 AS BIGINT)
`

type sqlQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

type queryCountRow struct {
	Count int64 `db:"count"`
}

type apiKeyUsageRow struct {
	TotalCents int64 `db:"total_cents" json:"total_cents"`
	TodayCents int64 `db:"today_cents" json:"today_cents"`
	MonthCents int64 `db:"month_cents" json:"month_cents"`
}

type CallLogRow struct {
	ID                    int64  `db:"id" json:"id"`
	CustomerID            int64  `db:"customer_id" json:"customer_id"`
	APIKeyID              int64  `db:"api_key_id" json:"api_key_id"`
	ModelID               int64  `db:"model_id" json:"model_id"`
	ReservationID         *int64 `db:"reservation_id" json:"reservation_id"`
	RequestID             string `db:"request_id" json:"request_id"`
	Stream                int64  `db:"stream" json:"stream"`
	Status                string `db:"status" json:"status"`
	HTTPStatus            *int64 `db:"http_status" json:"http_status"`
	UpstreamChannelID     *int64 `db:"upstream_channel_id" json:"upstream_channel_id"`
	UpstreamChannelName   string `db:"upstream_channel_name" json:"upstream_channel_name"`
	PromptTokens          *int64 `db:"prompt_tokens" json:"prompt_tokens"`
	PromptCacheHitTokens  *int64 `db:"prompt_cache_hit_tokens" json:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens *int64 `db:"prompt_cache_miss_tokens" json:"prompt_cache_miss_tokens"`
	CompletionTokens      *int64 `db:"completion_tokens" json:"completion_tokens"`
	TotalTokens           *int64 `db:"total_tokens" json:"total_tokens"`
	CostCents             *int64 `db:"cost_cents" json:"cost_cents"`
	ErrorMessage          string `db:"error_message" json:"error_message"`
	CreatedAt             string `db:"created_at" json:"created_at"`
	CompletedAt           string `db:"completed_at" json:"completed_at"`
	CustomerName          string `db:"customer_name" json:"customer_name"`
	KeyPreview            string `db:"key_preview" json:"key_preview"`
	ModelName             string `db:"model_name" json:"model_name"`
}

type LedgerRow struct {
	ID                int64  `db:"id" json:"id"`
	CustomerID        int64  `db:"customer_id" json:"customer_id"`
	Type              string `db:"type" json:"type"`
	AmountCents       int64  `db:"amount_cents" json:"amount_cents"`
	BalanceAfterCents int64  `db:"balance_after_cents" json:"balance_after_cents"`
	ReservationID     *int64 `db:"reservation_id" json:"reservation_id"`
	Note              string `db:"note" json:"note"`
	CreatedAt         string `db:"created_at" json:"created_at"`
	CustomerName      string `db:"customer_name" json:"customer_name"`
}

type DashboardStats struct {
	TotalCustomers      int64 `db:"total_customers" json:"total_customers"`
	ActiveCustomers     int64 `db:"active_customers" json:"active_customers"`
	TotalBalanceCents   int64 `db:"total_balance_cents" json:"total_balance_cents"`
	TotalFrozenCents    int64 `db:"total_frozen_cents" json:"total_frozen_cents"`
	TotalKeys           int64 `db:"total_keys" json:"total_keys"`
	ActiveKeys          int64 `db:"active_keys" json:"active_keys"`
	TotalModels         int64 `db:"total_models" json:"total_models"`
	ActiveModels        int64 `db:"active_models" json:"active_models"`
	TotalCalls          int64 `db:"total_calls" json:"total_calls"`
	SucceededCalls      int64 `db:"succeeded_calls" json:"succeeded_calls"`
	FailedCalls         int64 `db:"failed_calls" json:"failed_calls"`
	TotalTokens         int64 `db:"total_tokens" json:"total_tokens"`
	TotalRevenueCents   int64 `db:"total_revenue_cents" json:"total_revenue_cents"`
	TotalCostMicroCents int64 `db:"total_cost_micro_cents" json:"total_cost_micro_cents"`
	TodayCalls          int64 `db:"today_calls" json:"today_calls"`
	TodaySucceededCalls int64 `db:"today_succeeded_calls" json:"today_succeeded_calls"`
	TodayTokens         int64 `db:"today_tokens" json:"today_tokens"`
	TodayRevenueCents   int64 `db:"today_revenue_cents" json:"today_revenue_cents"`
	TodayCostMicroCents int64 `db:"today_cost_micro_cents" json:"today_cost_micro_cents"`
}

type CustomerUsageRow struct {
	CustomerID            int64  `db:"customer_id" json:"customer_id"`
	CustomerName          string `db:"customer_name" json:"customer_name"`
	BalanceCents          int64  `db:"balance_cents" json:"balance_cents"`
	FrozenCents           int64  `db:"frozen_cents" json:"frozen_cents"`
	TotalCalls            int64  `db:"total_calls" json:"total_calls"`
	SucceededCalls        int64  `db:"succeeded_calls" json:"succeeded_calls"`
	FailedCalls           int64  `db:"failed_calls" json:"failed_calls"`
	PromptTokens          int64  `db:"prompt_tokens" json:"prompt_tokens"`
	PromptCacheHitTokens  int64  `db:"prompt_cache_hit_tokens" json:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens int64  `db:"prompt_cache_miss_tokens" json:"prompt_cache_miss_tokens"`
	CompletionTokens      int64  `db:"completion_tokens" json:"completion_tokens"`
	TotalTokens           int64  `db:"total_tokens" json:"total_tokens"`
	RevenueCents          int64  `db:"revenue_cents" json:"revenue_cents"`
	CostMicroCents        int64  `db:"cost_micro_cents" json:"cost_micro_cents"`
}

type ModelUsageRow struct {
	ModelName             string `db:"model_name" json:"model_name"`
	TotalCalls            int64  `db:"total_calls" json:"total_calls"`
	SucceededCalls        int64  `db:"succeeded_calls" json:"succeeded_calls"`
	PromptTokens          int64  `db:"prompt_tokens" json:"prompt_tokens"`
	PromptCacheHitTokens  int64  `db:"prompt_cache_hit_tokens" json:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens int64  `db:"prompt_cache_miss_tokens" json:"prompt_cache_miss_tokens"`
	CompletionTokens      int64  `db:"completion_tokens" json:"completion_tokens"`
	TotalTokens           int64  `db:"total_tokens" json:"total_tokens"`
	RevenueCents          int64  `db:"revenue_cents" json:"revenue_cents"`
	CostMicroCents        int64  `db:"cost_micro_cents" json:"cost_micro_cents"`
}

func (a *App) GetDashboardStats(ctx context.Context) (map[string]int64, error) {
	stats := map[string]int64{}
	queries := []string{
		`SELECT
		   COUNT(*) AS total_customers,
		   COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_customers,
		   COALESCE(SUM(balance_cents), 0) AS total_balance_cents,
		   COALESCE(SUM(frozen_cents), 0) AS total_frozen_cents
		 FROM customers`,
		`SELECT
		   COUNT(*) AS total_keys,
		   COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_keys
		 FROM api_keys`,
		`SELECT
		   COUNT(*) AS total_models,
		   COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_models
		 FROM model_configs WHERE deleted_at IS NULL`,
		`SELECT
		   COUNT(*) AS total_calls,
		   COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
		   COALESCE(SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_calls,
		   COALESCE(SUM(total_tokens), 0) AS total_tokens,
		   COALESCE(SUM(cost_cents), 0) AS total_revenue_cents
		 FROM call_logs`,
		`SELECT
		   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN ` + upstreamCostSQL + ` ELSE 0 END), 0) AS total_cost_micro_cents
		 FROM call_logs
		 JOIN model_configs ON model_configs.id = call_logs.model_id`,
	}
	for _, sql := range queries {
		rows, err := a.DB.Query(ctx, sql)
		if err != nil {
			return nil, err
		}
		values, err := pgx.CollectOneRow(rows, pgx.RowToMap)
		rows.Close()
		if err != nil {
			return nil, err
		}
		for key, value := range values {
			stats[key] = int64FromDB(value)
		}
	}
	today := time.Now().UTC().Format("2006-01-02")
	rows, err := a.DB.Query(ctx, `SELECT
	   COUNT(*) AS today_calls,
	   COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS today_succeeded_calls,
	   COALESCE(SUM(total_tokens), 0) AS today_tokens,
	   COALESCE(SUM(cost_cents), 0) AS today_revenue_cents
	 FROM call_logs
	 WHERE substring(created_at from 1 for 10) = $1`, today)
	if err != nil {
		return nil, err
	}
	todayValues, err := pgx.CollectOneRow(rows, pgx.RowToMap)
	rows.Close()
	if err != nil {
		return nil, err
	}
	for key, value := range todayValues {
		stats[key] = int64FromDB(value)
	}
	rows, err = a.DB.Query(ctx, `SELECT
	   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN `+upstreamCostSQL+` ELSE 0 END), 0) AS today_cost_micro_cents
	 FROM call_logs
	 JOIN model_configs ON model_configs.id = call_logs.model_id
	 WHERE substring(call_logs.created_at from 1 for 10) = $1`, today)
	if err != nil {
		return nil, err
	}
	todayCostValues, err := pgx.CollectOneRow(rows, pgx.RowToMap)
	rows.Close()
	if err != nil {
		return nil, err
	}
	for key, value := range todayCostValues {
		stats[key] = int64FromDB(value)
	}
	return stats, nil
}

func (a *App) GetModelUsageStats(ctx context.Context) ([]ModelUsageRow, error) {
	return queryMany[ModelUsageRow](
		ctx,
		a.DB,
		`SELECT
		   model_configs.public_name AS model_name,
		   COUNT(call_logs.id) AS total_calls,
		   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
		   COALESCE(SUM(call_logs.prompt_tokens), 0) AS prompt_tokens,
		   COALESCE(SUM(call_logs.prompt_cache_hit_tokens), 0) AS prompt_cache_hit_tokens,
		   COALESCE(SUM(COALESCE(call_logs.prompt_cache_miss_tokens, call_logs.prompt_tokens, 0)), 0) AS prompt_cache_miss_tokens,
		   COALESCE(SUM(call_logs.completion_tokens), 0) AS completion_tokens,
		   COALESCE(SUM(call_logs.total_tokens), 0) AS total_tokens,
		   COALESCE(SUM(call_logs.cost_cents), 0) AS revenue_cents,
		   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN `+upstreamCostSQL+` ELSE 0 END), 0) AS cost_micro_cents
		 FROM model_configs
		 LEFT JOIN call_logs ON call_logs.model_id = model_configs.id
		 WHERE model_configs.deleted_at IS NULL
		 GROUP BY model_configs.id
		 ORDER BY revenue_cents DESC, total_calls DESC`,
	)
}

func (a *App) GetCustomerUsageStats(ctx context.Context, query string) ([]CustomerUsageRow, error) {
	sql := `SELECT
	   customers.id AS customer_id,
	   customers.name AS customer_name,
	   customers.balance_cents,
	   customers.frozen_cents,
	   COUNT(call_logs.id) AS total_calls,
	   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
	   COALESCE(SUM(CASE WHEN call_logs.status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_calls,
	   COALESCE(SUM(call_logs.prompt_tokens), 0) AS prompt_tokens,
	   COALESCE(SUM(call_logs.prompt_cache_hit_tokens), 0) AS prompt_cache_hit_tokens,
	   COALESCE(SUM(COALESCE(call_logs.prompt_cache_miss_tokens, call_logs.prompt_tokens, 0)), 0) AS prompt_cache_miss_tokens,
	   COALESCE(SUM(call_logs.completion_tokens), 0) AS completion_tokens,
	   COALESCE(SUM(call_logs.total_tokens), 0) AS total_tokens,
	   COALESCE(SUM(call_logs.cost_cents), 0) AS revenue_cents,
	   COALESCE(SUM(CASE WHEN call_logs.status = 'succeeded' THEN ` + upstreamCostSQL + ` ELSE 0 END), 0) AS cost_micro_cents
	 FROM customers
	 LEFT JOIN call_logs ON call_logs.customer_id = customers.id
	 LEFT JOIN model_configs ON model_configs.id = call_logs.model_id`
	args := []any{}
	if strings.TrimSpace(query) != "" {
		sql += " WHERE customers.name ILIKE $1"
		args = append(args, "%"+strings.TrimSpace(query)+"%")
	}
	sql += " GROUP BY customers.id ORDER BY revenue_cents DESC, total_calls DESC, customers.id DESC"
	return queryMany[CustomerUsageRow](ctx, a.DB, sql, args...)
}

type CustomerSummary struct {
	Customer Customer         `json:"customer"`
	Usage    map[string]int64 `json:"usage"`
	Finance  map[string]int64 `json:"finance"`
	KeyStats map[string]int64 `json:"keyStats"`
}

type customerSummaryUsageRow struct {
	TotalCalls            int64 `db:"total_calls"`
	SucceededCalls        int64 `db:"succeeded_calls"`
	FailedCalls           int64 `db:"failed_calls"`
	PromptTokens          int64 `db:"prompt_tokens"`
	PromptCacheHitTokens  int64 `db:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens int64 `db:"prompt_cache_miss_tokens"`
	CompletionTokens      int64 `db:"completion_tokens"`
	TotalTokens           int64 `db:"total_tokens"`
	TotalCostCents        int64 `db:"total_cost_cents"`
	CostMicroCents        int64 `db:"cost_micro_cents"`
}

type customerSummaryFinanceRow struct {
	TotalRechargeCents int64 `db:"total_recharge_cents"`
}

type customerSummaryKeyStatsRow struct {
	TotalKeys  int64 `db:"total_keys"`
	ActiveKeys int64 `db:"active_keys"`
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func boolInt(value bool) int64 {
	if value {
		return 1
	}
	return 0
}

func isTruthy(value int64) bool {
	return value != 0
}

func yuanToCents(value any) (int64, error) {
	if value == nil {
		return 0, nil
	}
	text := strings.TrimSpace(fmt.Sprint(value))
	if text == "<nil>" {
		text = ""
	}
	if text == "" {
		text = "0"
	}
	matched, _ := regexp.MatchString(`^\d+(\.\d{1,2})?$`, text)
	if !matched {
		return 0, errors.New("金额必须是非负人民币数字，最多两位小数")
	}
	parts := strings.SplitN(text, ".", 2)
	yuanPart := parseInt64(parts[0])
	fen := "00"
	if len(parts) == 2 {
		fen = (parts[1] + "00")[:2]
	}
	return yuanPart*100 + parseInt64(fen), nil
}

func centsToYuan(cents int64) string {
	return fmt.Sprintf("%.2f", float64(cents)/100)
}

func priceYuanToMicroCents(value any) (int64, error) {
	if value == nil {
		return 0, nil
	}
	text := strings.TrimSpace(fmt.Sprint(value))
	if text == "<nil>" {
		text = ""
	}
	if text == "" {
		text = "0"
	}
	matched, _ := regexp.MatchString(`^\d+(\.\d{1,6})?$`, text)
	if !matched {
		return 0, errors.New("模型价格必须是非负人民币数字，最多六位小数")
	}
	parts := strings.SplitN(text, ".", 2)
	yuanPart := parseInt64(parts[0])
	frac := "000000"
	if len(parts) == 2 {
		frac = (parts[1] + "000000")[:6]
	}
	return yuanPart*1_000_000 + parseInt64(frac), nil
}

func microCentsToYuan(microCents int64) string {
	return fmt.Sprintf("%.6f", float64(microCents)/1_000_000)
}

func parseInt64(value string) int64 {
	var out int64
	for _, r := range value {
		out = out*10 + int64(r-'0')
	}
	return out
}

func queryOne[T any](ctx context.Context, q sqlQuerier, sql string, args ...any) (*T, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	value, err := pgx.CollectOneRow(rows, pgx.RowToStructByNameLax[T])
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &value, nil
}

func queryMany[T any](ctx context.Context, q sqlQuerier, sql string, args ...any) ([]T, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return pgx.CollectRows(rows, pgx.RowToStructByNameLax[T])
}

func withTx[T any](ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) (T, error)) (T, error) {
	var zero T
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return zero, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	value, err := fn(tx)
	if err != nil {
		return zero, err
	}
	if err := tx.Commit(ctx); err != nil {
		return zero, err
	}
	return value, nil
}

func normalizeCustomerGroupName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" {
		return "", errors.New("客户分组名称不能为空")
	}
	if len([]rune(name)) > 40 {
		return "", errors.New("客户分组名称最多 40 个字")
	}
	return name, nil
}

func normalizePriceMultiplierBPS(value any) (int64, error) {
	multiplier := strings.TrimSpace(fmt.Sprint(value))
	if multiplier == "" {
		multiplier = "1"
	}
	parts := strings.SplitN(multiplier, ".", 2)
	intPart := parseInt64(parts[0])
	if intPart <= 0 || intPart > 100 {
		return 0, errors.New("价格倍率必须大于 0 且不超过 100")
	}
	frac := "0000"
	if len(parts) == 2 {
		frac = (parts[1] + "0000")[:4]
	}
	return intPart*10_000 + parseInt64(frac), nil
}

func normalizeCustomerLoginUsername(value string) (string, error) {
	username := strings.TrimSpace(value)
	if username == "" {
		return "", nil
	}
	if !customerLoginUsernamePattern.MatchString(username) {
		return "", errors.New("客户登录账号只能使用字母、数字、点、下划线、+、@ 或短横线")
	}
	return username, nil
}

func normalizeCustomerPassword(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	if len(value) < 6 {
		return "", errors.New("客户登录密码至少 6 位")
	}
	return value, nil
}

func normalizeQuotaCents(value any) (int64, error) {
	return yuanToCents(value)
}

func normalizeModelList(value string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	seen := map[string]struct{}{}
	items := make([]string, 0)
	for _, item := range strings.Split(value, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		items = append(items, item)
	}
	return strings.Join(items, ",")
}

func normalizeProvider(value string) (string, error) {
	provider := strings.ToLower(strings.TrimSpace(value))
	if provider == "" {
		provider = "deepseek"
	}
	if !providerPattern.MatchString(provider) {
		return "", errors.New("渠道类型只能使用 2-32 位字母、数字、下划线或短横线")
	}
	return provider, nil
}

func normalizeChannelProtocol(value string) (string, error) {
	protocol := strings.ToLower(strings.TrimSpace(value))
	if protocol == "" {
		protocol = "openai-compatible"
	}
	if protocol != "openai-compatible" && protocol != "anthropic" {
		return "", errors.New("渠道协议只能是 OpenAI 兼容或 Anthropic / Claude")
	}
	return protocol, nil
}

func normalizeChannelBaseURL(value string) (string, error) {
	baseURL := NormalizeBaseURL(strings.TrimSpace(value))
	if baseURL == "" {
		return "", errors.New("渠道 Base URL 不能为空")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", errors.New("渠道 Base URL 格式不正确")
	}
	return baseURL, nil
}

func channelKeyPreview(apiKey string) string {
	if apiKey == "" {
		return ""
	}
	if len(apiKey) <= 12 {
		return apiKey[:4] + "..."
	}
	return apiKey[:6] + "..." + apiKey[len(apiKey)-4:]
}

func (a *App) GetModelByPublicName(ctx context.Context, name string) (*ModelConfig, error) {
	return queryOne[ModelConfig](ctx, a.DB, modelConfigSelectSQL+" WHERE public_name = $1 AND deleted_at IS NULL", name)
}

func (a *App) ListModels(ctx context.Context, includeDisabled bool) ([]ModelConfig, error) {
	if includeDisabled {
		return queryMany[ModelConfig](ctx, a.DB, modelConfigSelectSQL+" WHERE deleted_at IS NULL ORDER BY id DESC")
	}
	return queryMany[ModelConfig](ctx, a.DB, modelConfigSelectSQL+" WHERE is_active = 1 AND deleted_at IS NULL ORDER BY public_name")
}

func (a *App) GetAdminByUsername(ctx context.Context, username string) (*Admin, error) {
	return queryOne[Admin](ctx, a.DB, "SELECT * FROM admins WHERE username = $1", username)
}

func (a *App) GetAdminByID(ctx context.Context, id int64) (*Admin, error) {
	return queryOne[Admin](ctx, a.DB, "SELECT * FROM admins WHERE id = $1", id)
}

func (a *App) VerifyAdmin(ctx context.Context, username, password string) (*Admin, error) {
	admin, err := a.GetAdminByUsername(ctx, username)
	if err != nil || admin == nil {
		return nil, err
	}
	if !appcrypto.VerifyPassword(password, admin.PasswordHash) {
		return nil, nil
	}
	return admin, nil
}

func (a *App) CreateAdmin(ctx context.Context, username, password string) error {
	hash, err := appcrypto.HashPassword(password)
	if err != nil {
		return err
	}
	_, err = a.DB.Exec(ctx, "INSERT INTO admins (username, password_hash, created_at) VALUES ($1, $2, $3)", username, hash, nowISO())
	return err
}

func (a *App) ResetAdmin(ctx context.Context, id int64, username, password string) error {
	hash, err := appcrypto.HashPassword(password)
	if err != nil {
		return err
	}
	_, err = a.DB.Exec(ctx, "UPDATE admins SET username = $1, password_hash = $2 WHERE id = $3", username, hash, id)
	return err
}

func (a *App) UpdateAdminProfile(ctx context.Context, id int64, username, currentPassword, newPassword string) error {
	admin, err := a.GetAdminByID(ctx, id)
	if err != nil {
		return err
	}
	if admin == nil {
		return errors.New("管理员不存在")
	}
	if !appcrypto.VerifyPassword(currentPassword, admin.PasswordHash) {
		return errors.New("当前密码错误")
	}
	nextHash := admin.PasswordHash
	if newPassword != "" {
		nextHash, err = appcrypto.HashPassword(newPassword)
		if err != nil {
			return err
		}
	}
	_, err = a.DB.Exec(ctx, "UPDATE admins SET username = $1, password_hash = $2 WHERE id = $3", strings.TrimSpace(username), nextHash, id)
	return err
}

func (a *App) ListAdmins(ctx context.Context) ([]Admin, error) {
	return queryMany[Admin](ctx, a.DB, "SELECT id, username, password_hash, created_at FROM admins ORDER BY id")
}

func (a *App) GetCustomer(ctx context.Context, id int64) (*Customer, error) {
	return queryOne[Customer](ctx, a.DB, customerSelectSQL+" WHERE customers.id = $1", id)
}

func (a *App) GetCustomerByLoginUsername(ctx context.Context, username string) (*Customer, error) {
	return queryOne[Customer](ctx, a.DB, customerSelectSQL+" WHERE customers.login_username = $1", username)
}

func (a *App) ListCustomers(ctx context.Context) ([]Customer, error) {
	return queryMany[Customer](ctx, a.DB, customerSelectSQL+" ORDER BY customers.id DESC")
}

func (a *App) SearchCustomers(ctx context.Context, query string) ([]Customer, error) {
	text := strings.TrimSpace(query)
	if text == "" {
		return a.ListCustomers(ctx)
	}
	return queryMany[Customer](
		ctx,
		a.DB,
		customerSelectSQL+` WHERE customers.name ILIKE $1 OR customers.login_username ILIKE $1
		 ORDER BY customers.id DESC`,
		"%"+text+"%",
	)
}

func (a *App) ListCustomerGroups(ctx context.Context) ([]CustomerGroup, error) {
	return queryMany[CustomerGroup](ctx, a.DB, "SELECT * FROM customer_groups ORDER BY is_default DESC, id ASC")
}

func (a *App) UpsertCustomerGroup(ctx context.Context, id int64, name string, priceMultiplier any, isDefault bool) (*CustomerGroup, error) {
	groupName, err := normalizeCustomerGroupName(name)
	if err != nil {
		return nil, err
	}
	priceMultiplierBPS, err := normalizePriceMultiplierBPS(priceMultiplier)
	if err != nil {
		return nil, err
	}
	return withTx(ctx, a.DB, func(tx pgx.Tx) (*CustomerGroup, error) {
		if isDefault {
			if _, err := tx.Exec(ctx, "UPDATE customer_groups SET is_default = 0"); err != nil {
				return nil, err
			}
		}
		groupID := id
		if groupID > 0 {
			existing, err := queryOne[CustomerGroup](ctx, tx, "SELECT * FROM customer_groups WHERE id = $1", groupID)
			if err != nil {
				return nil, err
			}
			if existing == nil {
				return nil, errors.New("客户分组不存在")
			}
			if _, err := tx.Exec(
				ctx,
				`UPDATE customer_groups
				 SET name = $1, price_multiplier_bps = $2, is_default = $3, updated_at = $4
				 WHERE id = $5`,
				groupName,
				priceMultiplierBPS,
				boolInt(isDefault),
				nowISO(),
				groupID,
			); err != nil {
				return nil, err
			}
		} else {
			row, err := queryOne[struct {
				ID int64 `db:"id"`
			}](
				ctx,
				tx,
				`INSERT INTO customer_groups (name, price_multiplier_bps, is_default, created_at, updated_at)
				 VALUES ($1, $2, $3, $4, $4)
				 RETURNING id`,
				groupName,
				priceMultiplierBPS,
				boolInt(isDefault),
				nowISO(),
			)
			if err != nil {
				return nil, err
			}
			if row == nil {
				return nil, errors.New("创建客户分组失败")
			}
			groupID = row.ID
		}
		count, err := queryOne[queryCountRow](ctx, tx, "SELECT COUNT(*) AS count FROM customer_groups WHERE is_default = 1")
		if err != nil {
			return nil, err
		}
		if count == nil || count.Count == 0 {
			if _, err := tx.Exec(ctx, "UPDATE customer_groups SET is_default = 1 WHERE id = $1", groupID); err != nil {
				return nil, err
			}
		}
		group, err := queryOne[CustomerGroup](ctx, tx, "SELECT * FROM customer_groups WHERE id = $1", groupID)
		if err != nil {
			return nil, err
		}
		if group == nil {
			return nil, errors.New("客户分组不存在")
		}
		return group, nil
	})
}

func (a *App) AddBalance(ctx context.Context, customerID int64, yuan any, note string) error {
	cents, err := yuanToCents(yuan)
	if err != nil {
		return err
	}
	if cents <= 0 {
		return errors.New("充值金额必须大于 0")
	}
	if strings.TrimSpace(note) == "" {
		note = "手动充值"
	}

	_, err = withTx(ctx, a.DB, func(tx pgx.Tx) (struct{}, error) {
		customer, err := queryOne[Customer](
			ctx,
			tx,
			customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE",
			customerID,
		)
		if err != nil {
			return struct{}{}, err
		}
		if customer == nil {
			return struct{}{}, errors.New("客户不存在")
		}
		nextBalance := customer.BalanceCents + cents
		if _, err := tx.Exec(
			ctx,
			"UPDATE customers SET balance_cents = $1 WHERE id = $2",
			nextBalance,
			customerID,
		); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO balance_ledger (
         customer_id, type, amount_cents, balance_after_cents, note, created_at
       ) VALUES ($1, 'recharge', $2, $3, $4, $5)`,
			customerID,
			cents,
			nextBalance,
			note,
			nowISO(),
		); err != nil {
			return struct{}{}, err
		}
		return struct{}{}, nil
	})
	return err
}

type CreateCustomerInput struct {
	Name                       string
	LoginUsername              string
	LoginPassword              string
	LoginPasswordHash          string
	GroupID                    int64
	LoginFrozen                int64
	EmailVerified              int64
	EmailVerificationToken     string
	EmailVerificationExpiresAt string
}

func (a *App) CreateCustomer(ctx context.Context, name string) (*Customer, error) {
	return a.CreateCustomerWithOptions(ctx, CreateCustomerInput{Name: name, GroupID: 1})
}

func (a *App) CreateCustomerWithOptions(ctx context.Context, input CreateCustomerInput) (*Customer, error) {
	nextName := strings.TrimSpace(input.Name)
	if nextName == "" {
		return nil, errors.New("客户名称不能为空")
	}
	groupID := input.GroupID
	if groupID <= 0 {
		groupID = 1
	}
	loginUsername, err := normalizeCustomerLoginUsername(input.LoginUsername)
	if err != nil {
		return nil, err
	}
	loginPassword, err := normalizeCustomerPassword(input.LoginPassword)
	if err != nil {
		return nil, err
	}
	var passwordHash any
	if strings.TrimSpace(input.LoginPasswordHash) != "" {
		passwordHash = strings.TrimSpace(input.LoginPasswordHash)
	} else if loginPassword != "" {
		hash, err := appcrypto.HashPassword(loginPassword)
		if err != nil {
			return nil, err
		}
		passwordHash = hash
	}
	var usernameValue any
	if loginUsername != "" {
		usernameValue = loginUsername
	}
	var tokenValue any
	if strings.TrimSpace(input.EmailVerificationToken) != "" {
		tokenValue = strings.TrimSpace(input.EmailVerificationToken)
	}
	var expiresValue any
	if strings.TrimSpace(input.EmailVerificationExpiresAt) != "" {
		expiresValue = strings.TrimSpace(input.EmailVerificationExpiresAt)
	}
	row, err := queryOne[struct {
		ID int64 `db:"id"`
	}](
		ctx,
		a.DB,
		`INSERT INTO customers (
		   name, group_id, login_username, login_password_hash, login_frozen,
		   email_verified, email_verification_token, email_verification_expires_at,
		   balance_cents, frozen_cents, is_active, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 1, $9)
		 RETURNING id`,
		nextName,
		groupID,
		usernameValue,
		passwordHash,
		input.LoginFrozen,
		input.EmailVerified,
		tokenValue,
		expiresValue,
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建客户失败")
	}
	return a.GetCustomer(ctx, row.ID)
}

func (a *App) SetCustomerGroup(ctx context.Context, customerID, groupID int64) (*Customer, error) {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, errors.New("客户不存在")
	}
	group, err := queryOne[CustomerGroup](ctx, a.DB, "SELECT * FROM customer_groups WHERE id = $1", groupID)
	if err != nil {
		return nil, err
	}
	if group == nil {
		return nil, errors.New("客户分组不存在")
	}
	if _, err := a.DB.Exec(ctx, "UPDATE customers SET group_id = $1 WHERE id = $2", groupID, customerID); err != nil {
		return nil, err
	}
	return a.GetCustomer(ctx, customerID)
}

func (a *App) SetCustomerLogin(ctx context.Context, customerID int64, username, password string) error {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return err
	}
	if customer == nil {
		return errors.New("客户不存在")
	}
	loginUsername, err := normalizeCustomerLoginUsername(username)
	if err != nil {
		return err
	}
	loginPassword, err := normalizeCustomerPassword(password)
	if err != nil {
		return err
	}
	if loginUsername == "" || loginPassword == "" {
		return errors.New("客户登录账号和密码不能为空")
	}
	hash, err := appcrypto.HashPassword(loginPassword)
	if err != nil {
		return err
	}
	_, err = a.DB.Exec(
		ctx,
		"UPDATE customers SET login_username = $1, login_password_hash = $2, login_frozen = 0 WHERE id = $3",
		loginUsername,
		hash,
		customerID,
	)
	return err
}

func (a *App) SetCustomerLoginFrozen(ctx context.Context, customerID int64, frozen bool) error {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return err
	}
	if customer == nil {
		return errors.New("客户不存在")
	}
	if customer.LoginUsername == "" || customer.LoginPasswordHash == "" {
		return errors.New("客户尚未开通登录账号")
	}
	_, err = a.DB.Exec(ctx, "UPDATE customers SET login_frozen = $1 WHERE id = $2", boolInt(frozen), customerID)
	return err
}

func (a *App) SetCustomerActive(ctx context.Context, customerID int64, active bool) error {
	_, err := a.DB.Exec(ctx, "UPDATE customers SET is_active = $1 WHERE id = $2", boolInt(active), customerID)
	return err
}

var customerDeleteStatements = []string{
	"DELETE FROM admin_operation_logs WHERE target_type = 'customer' AND target_id = $1",
	"DELETE FROM call_logs WHERE customer_id = $1",
	"DELETE FROM balance_ledger WHERE customer_id = $1",
	"DELETE FROM recharge_requests WHERE customer_id = $1",
	"DELETE FROM client_feedback WHERE customer_id = $1",
	"DELETE FROM reservations WHERE customer_id = $1",
	"DELETE FROM api_keys WHERE customer_id = $1",
	"DELETE FROM customers WHERE id = $1",
}

func deleteCustomerTx(ctx context.Context, tx pgx.Tx, customerID int64) error {
	customer, err := queryOne[Customer](
		ctx,
		tx,
		customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE",
		customerID,
	)
	if err != nil {
		return err
	}
	if customer == nil {
		return errors.New("客户不存在")
	}
	for _, stmt := range customerDeleteStatements[:len(customerDeleteStatements)-1] {
		if _, err := tx.Exec(ctx, stmt, customerID); err != nil {
			return err
		}
	}
	tag, err := tx.Exec(ctx, customerDeleteStatements[len(customerDeleteStatements)-1], customerID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errors.New("客户不存在")
	}
	return nil
}

func (a *App) DeleteCustomer(ctx context.Context, customerID int64) error {
	if customerID <= 0 {
		return errors.New("客户不存在")
	}
	_, err := withTx(ctx, a.DB, func(tx pgx.Tx) (struct{}, error) {
		return struct{}{}, deleteCustomerTx(ctx, tx, customerID)
	})
	return err
}

type CreateCustomerAPIKeyOptions struct {
	RateLimitPerMinute int64
	DailyQuotaYuan     any
	MonthlyQuotaYuan   any
	TotalQuotaYuan     any
	AllowedModels      string
	MaxTokensLimit     int64
}

type CreatedAPIKey struct {
	ID      int64  `json:"id"`
	APIKey  string `json:"apiKey"`
	Preview string `json:"preview"`
}

func (a *App) CreateCustomerAPIKey(
	ctx context.Context,
	customerID int64,
	name string,
	options CreateCustomerAPIKeyOptions,
) (*CreatedAPIKey, error) {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, errors.New("客户不存在")
	}
	nextName := strings.TrimSpace(name)
	if nextName == "" {
		return nil, errors.New("Key 名称不能为空")
	}

	rateLimitPerMinute := options.RateLimitPerMinute
	if rateLimitPerMinute == 0 {
		rateLimitPerMinute = 60
	}
	if rateLimitPerMinute < 0 || rateLimitPerMinute > 100000 {
		return nil, errors.New("限速必须是 0 到 100000 之间的整数")
	}
	maxTokensLimit := options.MaxTokensLimit
	if maxTokensLimit < 0 || maxTokensLimit > 1_000_000 {
		return nil, errors.New("max_tokens 上限必须是 0 到 1000000 之间的整数")
	}
	dailyQuotaCents, err := normalizeQuotaCents(options.DailyQuotaYuan)
	if err != nil {
		return nil, err
	}
	monthlyQuotaCents, err := normalizeQuotaCents(options.MonthlyQuotaYuan)
	if err != nil {
		return nil, err
	}
	totalQuotaCents, err := normalizeQuotaCents(options.TotalQuotaYuan)
	if err != nil {
		return nil, err
	}

	apiKey, err := appcrypto.CreateAPIKey()
	if err != nil {
		return nil, err
	}
	preview := apiKey[:12] + "..." + apiKey[len(apiKey)-6:]
	encryptedKey, err := appcrypto.EncryptText(a.Config.KeyEncryptionSecret, apiKey)
	if err != nil {
		return nil, err
	}

	row, err := queryOne[struct {
		ID int64 `db:"id"`
	}](
		ctx,
		a.DB,
		`INSERT INTO api_keys (
       customer_id, name, key_hash, key_preview, encrypted_key,
       rate_limit_per_minute, daily_quota_cents, monthly_quota_cents,
       total_quota_cents, allowed_models, max_tokens_limit, is_active, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12)
     RETURNING id`,
		customerID,
		nextName,
		appcrypto.HashAPIKey(apiKey),
		preview,
		encryptedKey,
		rateLimitPerMinute,
		dailyQuotaCents,
		monthlyQuotaCents,
		totalQuotaCents,
		normalizeModelList(options.AllowedModels),
		maxTokensLimit,
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建 API Key 失败")
	}
	return &CreatedAPIKey{
		ID:      row.ID,
		APIKey:  apiKey,
		Preview: preview,
	}, nil
}

func (a *App) ListAPIKeys(ctx context.Context, customerID int64) ([]APIKey, error) {
	sql := apiKeySelectSQL + " WHERE deleted_at IS NULL"
	args := make([]any, 0, 1)
	if customerID > 0 {
		sql += " AND customer_id = $1"
		args = append(args, customerID)
	}
	sql += " ORDER BY id DESC"
	return queryMany[APIKey](ctx, a.DB, sql, args...)
}

func (a *App) GetAPIKeyUsage(ctx context.Context, apiKeyID int64) (*apiKeyUsageRow, error) {
	now := time.Now().UTC()
	today := now.Format("2006-01-02")
	month := today[:7]
	row, err := queryOne[apiKeyUsageRow](
		ctx,
		a.DB,
		`SELECT
		   COALESCE(SUM(cost_cents), 0) AS total_cents,
		   COALESCE(
		     SUM(
		       CASE
		         WHEN substring(created_at from 1 for 10) = $1 THEN cost_cents
		         ELSE 0
		       END
		     ),
		     0
		   ) AS today_cents,
		   COALESCE(
		     SUM(
		       CASE
		         WHEN substring(created_at from 1 for 7) = $2 THEN cost_cents
		         ELSE 0
		       END
		     ),
		     0
		   ) AS month_cents
		 FROM call_logs
		 WHERE api_key_id = $3 AND status = 'succeeded'`,
		today,
		month,
		apiKeyID,
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return &apiKeyUsageRow{}, nil
	}
	return row, nil
}

type APIKeyWithUsage struct {
	APIKey
	FullKey    string          `json:"full_key"`
	UsageCents *apiKeyUsageRow `json:"usage_cents"`
}

func (a *App) ListAPIKeysForCustomer(ctx context.Context, customerID int64) ([]APIKeyWithUsage, error) {
	keys, err := a.ListAPIKeys(ctx, customerID)
	if err != nil {
		return nil, err
	}
	items := make([]APIKeyWithUsage, 0, len(keys))
	for _, key := range keys {
		fullKey := ""
		if key.EncryptedKey != "" {
			fullKey, err = appcrypto.DecryptText(a.Config.KeyEncryptionSecret, key.EncryptedKey)
			if err != nil {
				fullKey = ""
			}
		}
		usage, err := a.GetAPIKeyUsage(ctx, key.ID)
		if err != nil {
			return nil, err
		}
		items = append(items, APIKeyWithUsage{
			APIKey:     key,
			FullKey:    fullKey,
			UsageCents: usage,
		})
	}
	return items, nil
}

func (a *App) ListAPIKeysForAdmin(ctx context.Context, customerID int64) ([]APIKeyWithUsage, error) {
	return a.ListAPIKeysForCustomer(ctx, customerID)
}

func (a *App) SetAPIKeyActive(ctx context.Context, id int64, active bool) error {
	_, err := a.DB.Exec(ctx, "UPDATE api_keys SET is_active = $1 WHERE id = $2 AND deleted_at IS NULL", boolInt(active), id)
	return err
}

func (a *App) RenameAPIKey(ctx context.Context, id int64, name string) error {
	nextName := strings.TrimSpace(name)
	if nextName == "" {
		return errors.New("Key 名称不能为空")
	}
	_, err := a.DB.Exec(ctx, "UPDATE api_keys SET name = $1 WHERE id = $2 AND deleted_at IS NULL", nextName, id)
	return err
}

func (a *App) UpdateAPIKeyRateLimit(ctx context.Context, id, limit int64) error {
	if limit < 0 || limit > 100000 {
		return errors.New("限速必须是 0 到 100000 之间的整数")
	}
	_, err := a.DB.Exec(ctx, "UPDATE api_keys SET rate_limit_per_minute = $1 WHERE id = $2 AND deleted_at IS NULL", limit, id)
	return err
}

func (a *App) UpdateAPIKeyLimits(ctx context.Context, input UpdateCustomerAPIKeyInput) error {
	maxTokensLimit := input.MaxTokensLimit
	if maxTokensLimit < 0 || maxTokensLimit > 1_000_000 {
		return errors.New("max_tokens 上限必须是 0 到 1000000 之间的整数")
	}
	dailyQuotaCents, err := normalizeQuotaCents(input.DailyQuotaYuan)
	if err != nil {
		return err
	}
	monthlyQuotaCents, err := normalizeQuotaCents(input.MonthlyQuotaYuan)
	if err != nil {
		return err
	}
	totalQuotaCents, err := normalizeQuotaCents(input.TotalQuotaYuan)
	if err != nil {
		return err
	}
	_, err = a.DB.Exec(
		ctx,
		`UPDATE api_keys
		 SET daily_quota_cents = $1,
		     monthly_quota_cents = $2,
		     total_quota_cents = $3,
		     allowed_models = $4,
		     max_tokens_limit = $5
		 WHERE id = $6 AND deleted_at IS NULL`,
		dailyQuotaCents,
		monthlyQuotaCents,
		totalQuotaCents,
		normalizeModelList(input.AllowedModels),
		maxTokensLimit,
		input.ID,
	)
	return err
}

func (a *App) DeleteAPIKey(ctx context.Context, id int64) error {
	_, err := a.DB.Exec(
		ctx,
		"UPDATE api_keys SET is_active = 0, deleted_at = $1 WHERE id = $2 AND deleted_at IS NULL",
		nowISO(),
		id,
	)
	return err
}

func (a *App) VerifyCustomerLogin(ctx context.Context, username, password string) (*Customer, error) {
	customer, err := a.GetCustomerByLoginUsername(ctx, strings.TrimSpace(username))
	if err != nil || customer == nil {
		return nil, err
	}
	if customer.LoginPasswordHash == "" || !appcrypto.VerifyPassword(password, customer.LoginPasswordHash) {
		return nil, nil
	}
	if customer.LoginFrozen != 0 || customer.IsActive == 0 {
		return nil, nil
	}
	if customer.EmailVerified == 0 && customer.EmailVerificationToken != "" {
		return nil, nil
	}
	if _, err := a.DB.Exec(ctx, "UPDATE customers SET last_login_at = $1 WHERE id = $2", nowISO(), customer.ID); err != nil {
		return nil, err
	}
	return a.GetCustomer(ctx, customer.ID)
}

func (a *App) UpdateCustomerPassword(ctx context.Context, customerID int64, currentPassword, newPassword string) error {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return err
	}
	if customer == nil || customer.LoginPasswordHash == "" {
		return errors.New("客户登录账号不存在")
	}
	if customer.LoginFrozen != 0 {
		return errors.New("客户中心登录已冻结")
	}
	if !appcrypto.VerifyPassword(currentPassword, customer.LoginPasswordHash) {
		return errors.New("当前密码错误")
	}
	normalizedPassword, err := normalizeCustomerPassword(newPassword)
	if err != nil {
		return err
	}
	if normalizedPassword == "" {
		return errors.New("新密码不能为空")
	}
	hash, err := appcrypto.HashPassword(normalizedPassword)
	if err != nil {
		return err
	}
	_, err = a.DB.Exec(ctx, "UPDATE customers SET login_password_hash = $1 WHERE id = $2", hash, customerID)
	return err
}

type UpdateCustomerAPIKeyInput struct {
	ID                 int64
	CustomerID         int64
	Name               string
	RateLimitPerMinute int64
	DailyQuotaYuan     any
	MonthlyQuotaYuan   any
	TotalQuotaYuan     any
	AllowedModels      string
	MaxTokensLimit     int64
}

func (a *App) UpdateCustomerAPIKey(ctx context.Context, input UpdateCustomerAPIKeyInput) error {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return errors.New("Key 名称不能为空")
	}
	rateLimitPerMinute := input.RateLimitPerMinute
	if rateLimitPerMinute < 0 || rateLimitPerMinute > 100000 {
		return errors.New("限速必须是 0 到 100000 之间的整数")
	}
	maxTokensLimit := input.MaxTokensLimit
	if maxTokensLimit < 0 || maxTokensLimit > 1_000_000 {
		return errors.New("max_tokens 上限必须是 0 到 1000000 之间的整数")
	}
	dailyQuotaCents, err := normalizeQuotaCents(input.DailyQuotaYuan)
	if err != nil {
		return err
	}
	monthlyQuotaCents, err := normalizeQuotaCents(input.MonthlyQuotaYuan)
	if err != nil {
		return err
	}
	totalQuotaCents, err := normalizeQuotaCents(input.TotalQuotaYuan)
	if err != nil {
		return err
	}
	result, err := a.DB.Exec(
		ctx,
		`UPDATE api_keys
		 SET name = $1,
		     rate_limit_per_minute = $2,
		     daily_quota_cents = $3,
		     monthly_quota_cents = $4,
		     total_quota_cents = $5,
		     allowed_models = $6,
		     max_tokens_limit = $7
		 WHERE id = $8 AND customer_id = $9 AND deleted_at IS NULL`,
		name,
		rateLimitPerMinute,
		dailyQuotaCents,
		monthlyQuotaCents,
		totalQuotaCents,
		normalizeModelList(input.AllowedModels),
		maxTokensLimit,
		input.ID,
		input.CustomerID,
	)
	if err != nil {
		return err
	}
	if result.RowsAffected() == 0 {
		return errors.New("Key 不存在或无权编辑")
	}
	return nil
}

func (a *App) DeleteCustomerAPIKey(ctx context.Context, id, customerID int64) error {
	now := nowISO()
	result, err := a.DB.Exec(
		ctx,
		`UPDATE api_keys
		 SET is_active = 0, deleted_at = $1
		 WHERE id = $2 AND customer_id = $3 AND deleted_at IS NULL`,
		now,
		id,
		customerID,
	)
	if err != nil {
		return err
	}
	if result.RowsAffected() == 0 {
		return errors.New("Key 不存在或无权删除")
	}
	return nil
}

func (a *App) ListCallLogsByCustomer(ctx context.Context, customerID, limit int64) ([]CallLogRow, error) {
	if limit <= 0 {
		limit = 100
	}
	return queryMany[CallLogRow](
		ctx,
		a.DB,
		`SELECT
		   call_logs.id,
		   call_logs.customer_id,
		   call_logs.api_key_id,
		   call_logs.model_id,
		   call_logs.reservation_id,
		   COALESCE(call_logs.request_id, '') AS request_id,
		   call_logs.stream,
		   call_logs.status,
		   call_logs.http_status,
		   call_logs.upstream_channel_id,
		   COALESCE(call_logs.upstream_channel_name, '') AS upstream_channel_name,
		   call_logs.prompt_tokens,
		   call_logs.prompt_cache_hit_tokens,
		   call_logs.prompt_cache_miss_tokens,
		   call_logs.completion_tokens,
		   call_logs.total_tokens,
		   call_logs.cost_cents,
		   COALESCE(call_logs.error_message, '') AS error_message,
		   call_logs.created_at,
		   COALESCE(call_logs.completed_at, '') AS completed_at,
		   customers.name AS customer_name,
		   api_keys.key_preview,
		   model_configs.public_name AS model_name
		 FROM call_logs
		 JOIN customers ON customers.id = call_logs.customer_id
		 JOIN api_keys ON api_keys.id = call_logs.api_key_id
		 JOIN model_configs ON model_configs.id = call_logs.model_id
		 WHERE call_logs.customer_id = $1
		 ORDER BY call_logs.id DESC
		 LIMIT $2`,
		customerID,
		limit,
	)
}

func (a *App) ListLedger(ctx context.Context, customerID, limit int64) ([]LedgerRow, error) {
	if limit <= 0 {
		limit = 100
	}
	sql := `SELECT
        balance_ledger.id,
        balance_ledger.customer_id,
        balance_ledger.type,
        balance_ledger.amount_cents,
        balance_ledger.balance_after_cents,
        balance_ledger.reservation_id,
        COALESCE(balance_ledger.note, '') AS note,
        balance_ledger.created_at,
        customers.name AS customer_name
      FROM balance_ledger
      JOIN customers ON customers.id = balance_ledger.customer_id`
	args := make([]any, 0, 2)
	if customerID > 0 {
		sql += " WHERE balance_ledger.customer_id = $1"
		args = append(args, customerID)
	}
	sql += fmt.Sprintf(" ORDER BY balance_ledger.id DESC LIMIT $%d", len(args)+1)
	args = append(args, limit)
	return queryMany[LedgerRow](ctx, a.DB, sql, args...)
}

func (a *App) GetPaymentSettings(ctx context.Context) (*PaymentSettings, error) {
	existing, err := queryOne[PaymentSettings](ctx, a.DB, "SELECT * FROM payment_settings WHERE id = 1")
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return existing, nil
	}
	row, err := queryOne[PaymentSettings](
		ctx,
		a.DB,
		`INSERT INTO payment_settings (
		   id, method, payee_name, account_info, qr_image_url, instructions,
		   min_recharge_cents, is_active, updated_at
		 ) VALUES (1, 'manual', '', '', '', $1, 0, 1, $2)
		 ON CONFLICT (id) DO NOTHING
		 RETURNING *`,
		"请先按管理员提供的方式付款，再提交充值申请。管理员核对后会为你入账。",
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row != nil {
		return row, nil
	}
	return queryOne[PaymentSettings](ctx, a.DB, "SELECT * FROM payment_settings WHERE id = 1")
}

func (a *App) UpdatePaymentSettings(ctx context.Context, method, payeeName, accountInfo, qrImageURL, instructions string, minRechargeYuan any, active bool) (*PaymentSettings, error) {
	method = strings.TrimSpace(method)
	if method == "" {
		method = "manual"
	}
	payeeName = strings.TrimSpace(payeeName)
	accountInfo = strings.TrimSpace(accountInfo)
	qrImageURL = strings.TrimSpace(qrImageURL)
	instructions = strings.TrimSpace(instructions)
	if len([]rune(method)) > 40 {
		return nil, errors.New("收款方式最多 40 个字")
	}
	if len([]rune(payeeName)) > 120 {
		return nil, errors.New("收款人最多 120 个字")
	}
	if len([]rune(accountInfo)) > 1000 {
		return nil, errors.New("收款账号说明最多 1000 个字")
	}
	if len([]rune(qrImageURL)) > 1000 {
		return nil, errors.New("二维码图片地址最多 1000 个字")
	}
	if len([]rune(instructions)) > 2000 {
		return nil, errors.New("充值说明最多 2000 个字")
	}
	minRechargeCents, err := yuanToCents(minRechargeYuan)
	if err != nil {
		return nil, err
	}
	row, err := queryOne[PaymentSettings](
		ctx,
		a.DB,
		`INSERT INTO payment_settings (
		   id, method, payee_name, account_info, qr_image_url, instructions,
		   min_recharge_cents, is_active, updated_at
		 ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT (id) DO UPDATE SET
		   method = EXCLUDED.method,
		   payee_name = EXCLUDED.payee_name,
		   account_info = EXCLUDED.account_info,
		   qr_image_url = EXCLUDED.qr_image_url,
		   instructions = EXCLUDED.instructions,
		   min_recharge_cents = EXCLUDED.min_recharge_cents,
		   is_active = EXCLUDED.is_active,
		   updated_at = EXCLUDED.updated_at
		 RETURNING *`,
		method,
		payeeName,
		accountInfo,
		qrImageURL,
		instructions,
		minRechargeCents,
		boolInt(active),
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("保存支付设置失败")
	}
	return row, nil
}

func (a *App) ListAnnouncements(ctx context.Context, includeInactive bool) ([]Announcement, error) {
	if includeInactive {
		return queryMany[Announcement](ctx, a.DB, "SELECT * FROM announcements ORDER BY id DESC")
	}
	return queryMany[Announcement](ctx, a.DB, "SELECT * FROM announcements WHERE is_active = 1 ORDER BY id DESC")
}

func (a *App) CreateAnnouncement(ctx context.Context, title, content string, active bool) (*Announcement, error) {
	title = strings.TrimSpace(title)
	content = strings.TrimSpace(content)
	if title == "" {
		return nil, errors.New("公告标题不能为空")
	}
	if content == "" {
		return nil, errors.New("公告内容不能为空")
	}
	row, err := queryOne[Announcement](
		ctx,
		a.DB,
		`INSERT INTO announcements (title, content, is_active, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $4)
		 RETURNING *`,
		title,
		content,
		boolInt(active),
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建公告失败")
	}
	return row, nil
}

func (a *App) SetAnnouncementActive(ctx context.Context, id int64, active bool) error {
	_, err := a.DB.Exec(ctx, "UPDATE announcements SET is_active = $1, updated_at = $2 WHERE id = $3", boolInt(active), nowISO(), id)
	return err
}

func (a *App) DeleteAnnouncement(ctx context.Context, id int64) error {
	result, err := a.DB.Exec(ctx, "DELETE FROM announcements WHERE id = $1", id)
	if err != nil {
		return err
	}
	if result.RowsAffected() == 0 {
		return errors.New("公告不存在")
	}
	return nil
}

func (a *App) ListClientFeedbackByCustomer(ctx context.Context, customerID, limit int64) ([]ClientFeedback, error) {
	if limit <= 0 {
		limit = 20
	}
	return queryMany[ClientFeedback](
		ctx,
		a.DB,
		`SELECT client_feedback.*, customers.name AS customer_name
		 FROM client_feedback
		 JOIN customers ON customers.id = client_feedback.customer_id
		 WHERE client_feedback.customer_id = $1
		 ORDER BY client_feedback.id DESC
		 LIMIT $2`,
		customerID,
		limit,
	)
}

func (a *App) ListClientFeedback(ctx context.Context, limit int64) ([]ClientFeedback, error) {
	if limit <= 0 {
		limit = 100
	}
	return queryMany[ClientFeedback](
		ctx,
		a.DB,
		`SELECT client_feedback.*, customers.name AS customer_name
		 FROM client_feedback
		 JOIN customers ON customers.id = client_feedback.customer_id
		 ORDER BY client_feedback.id DESC
		 LIMIT $1`,
		limit,
	)
}

func (a *App) SetClientFeedbackStatus(ctx context.Context, id int64, status string) error {
	nextStatus := strings.TrimSpace(status)
	if nextStatus == "" {
		nextStatus = "open"
	}
	if nextStatus != "open" && nextStatus != "completed" && nextStatus != "closed" {
		return errors.New("反馈状态不正确")
	}
	_, err := a.DB.Exec(ctx, "UPDATE client_feedback SET status = $1, updated_at = $2 WHERE id = $3", nextStatus, nowISO(), id)
	return err
}

func (a *App) CreateClientFeedback(ctx context.Context, customerID int64, kind, subject, content string) (*ClientFeedback, error) {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, errors.New("客户不存在")
	}
	kind = strings.TrimSpace(kind)
	if kind == "" {
		kind = "general"
	}
	subject = strings.TrimSpace(subject)
	content = strings.TrimSpace(content)
	if subject == "" {
		return nil, errors.New("反馈标题不能为空")
	}
	if content == "" {
		return nil, errors.New("反馈内容不能为空")
	}
	if len([]rune(subject)) > 120 {
		return nil, errors.New("反馈标题最多 120 个字")
	}
	if len([]rune(content)) > 2000 {
		return nil, errors.New("反馈内容最多 2000 个字")
	}
	row, err := queryOne[ClientFeedback](
		ctx,
		a.DB,
		`INSERT INTO client_feedback (
		   customer_id, type, subject, content, status, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, 'open', $5, $5)
		 RETURNING *`,
		customerID,
		trimRunes(kind, 40),
		subject,
		content,
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建反馈失败")
	}
	row.CustomerName = customer.Name
	return row, nil
}

func (a *App) DeleteClientFeedbackByCustomer(ctx context.Context, id, customerID int64) error {
	result, err := a.DB.Exec(
		ctx,
		"DELETE FROM client_feedback WHERE id = $1 AND customer_id = $2",
		id,
		customerID,
	)
	if err != nil {
		return err
	}
	if result.RowsAffected() == 0 {
		return errors.New("反馈不存在或无权删除")
	}
	return nil
}

func (a *App) ListRechargeRequestsByCustomer(ctx context.Context, customerID, limit int64) ([]RechargeRequest, error) {
	if limit <= 0 {
		limit = 50
	}
	return queryMany[RechargeRequest](
		ctx,
		a.DB,
		`SELECT
		   recharge_requests.id,
		   recharge_requests.customer_id,
		   customers.name AS customer_name,
		   recharge_requests.amount_cents,
		   COALESCE(recharge_requests.note, '') AS note,
		   recharge_requests.status,
		   COALESCE(recharge_requests.admin_note, '') AS admin_note,
		   COALESCE(recharge_requests.reviewed_by, '') AS reviewed_by,
		   COALESCE(recharge_requests.reviewed_at, '') AS reviewed_at,
		   recharge_requests.created_at,
		   recharge_requests.updated_at
		 FROM recharge_requests
		 JOIN customers ON customers.id = recharge_requests.customer_id
		 WHERE recharge_requests.customer_id = $1
		 ORDER BY recharge_requests.id DESC
		 LIMIT $2`,
		customerID,
		limit,
	)
}

func (a *App) ListRechargeRequests(ctx context.Context, limit int64) ([]RechargeRequest, error) {
	if limit <= 0 {
		limit = 100
	}
	return queryMany[RechargeRequest](
		ctx,
		a.DB,
		`SELECT
		   recharge_requests.id,
		   recharge_requests.customer_id,
		   customers.name AS customer_name,
		   recharge_requests.amount_cents,
		   COALESCE(recharge_requests.note, '') AS note,
		   recharge_requests.status,
		   COALESCE(recharge_requests.admin_note, '') AS admin_note,
		   COALESCE(recharge_requests.reviewed_by, '') AS reviewed_by,
		   COALESCE(recharge_requests.reviewed_at, '') AS reviewed_at,
		   recharge_requests.created_at,
		   recharge_requests.updated_at
		 FROM recharge_requests
		 JOIN customers ON customers.id = recharge_requests.customer_id
		 ORDER BY recharge_requests.id DESC
		 LIMIT $1`,
		limit,
	)
}

func (a *App) CreateRechargeRequest(ctx context.Context, customerID int64, amount any, note string) (*RechargeRequest, error) {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, errors.New("客户不存在")
	}
	amountCents, err := yuanToCents(amount)
	if err != nil {
		return nil, err
	}
	if amountCents <= 0 {
		return nil, errors.New("充值申请金额必须大于 0")
	}
	if amountCents > 10_000_000 {
		return nil, errors.New("单次充值申请不能超过 100000 元")
	}
	settings, err := a.GetPaymentSettings(ctx)
	if err != nil {
		return nil, err
	}
	if settings != nil && settings.MinRechargeCents > 0 && amountCents < settings.MinRechargeCents {
		return nil, fmt.Errorf("最低充值金额为 ¥%s", centsToYuan(settings.MinRechargeCents))
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 500 {
		return nil, errors.New("充值备注最多 500 个字")
	}
	row, err := queryOne[RechargeRequest](
		ctx,
		a.DB,
		`INSERT INTO recharge_requests (
		   customer_id, amount_cents, note, status, created_at, updated_at
		 ) VALUES ($1, $2, $3, 'pending', $4, $4)
		 RETURNING
		   id,
		   customer_id,
		   '' AS customer_name,
		   amount_cents,
		   COALESCE(note, '') AS note,
		   status,
		   COALESCE(admin_note, '') AS admin_note,
		   COALESCE(reviewed_by, '') AS reviewed_by,
		   COALESCE(reviewed_at, '') AS reviewed_at,
		   created_at,
		   updated_at`,
		customerID,
		amountCents,
		emptyToNil(note),
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建充值申请失败")
	}
	row.CustomerName = customer.Name
	return row, nil
}

func (a *App) ReviewRechargeRequest(ctx context.Context, id int64, status, adminUsername, adminNote string) error {
	status = strings.TrimSpace(status)
	if status != "approved" && status != "rejected" {
		return errors.New("充值申请状态不正确")
	}
	adminNote = strings.TrimSpace(adminNote)
	if len([]rune(adminNote)) > 500 {
		return errors.New("审核备注最多 500 个字")
	}
	_, err := withTx(ctx, a.DB, func(tx pgx.Tx) (struct{}, error) {
		request, err := queryOne[RechargeRequest](
			ctx,
			tx,
			`SELECT
			   id,
			   customer_id,
			   '' AS customer_name,
			   amount_cents,
			   COALESCE(note, '') AS note,
			   status,
			   COALESCE(admin_note, '') AS admin_note,
			   COALESCE(reviewed_by, '') AS reviewed_by,
			   COALESCE(reviewed_at, '') AS reviewed_at,
			   created_at,
			   updated_at
			 FROM recharge_requests
			 WHERE id = $1
			 FOR UPDATE`,
			id,
		)
		if err != nil {
			return struct{}{}, err
		}
		if request == nil {
			return struct{}{}, errors.New("充值申请不存在")
		}
		if request.Status != "pending" {
			return struct{}{}, errors.New("充值申请已处理，不能重复审核")
		}
		now := nowISO()
		if status == "approved" {
			customer, err := queryOne[Customer](ctx, tx, customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE", request.CustomerID)
			if err != nil {
				return struct{}{}, err
			}
			if customer == nil {
				return struct{}{}, errors.New("客户不存在")
			}
			nextBalance := customer.BalanceCents + request.AmountCents
			if _, err := tx.Exec(ctx, "UPDATE customers SET balance_cents = $1 WHERE id = $2", nextBalance, request.CustomerID); err != nil {
				return struct{}{}, err
			}
			note := fmt.Sprintf("充值申请 #%d", request.ID)
			if strings.TrimSpace(request.Note) != "" {
				note += "：" + strings.TrimSpace(request.Note)
			}
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO balance_ledger (
				   customer_id, type, amount_cents, balance_after_cents, note, created_at
				 ) VALUES ($1, 'recharge', $2, $3, $4, $5)`,
				request.CustomerID,
				request.AmountCents,
				nextBalance,
				note,
				now,
			); err != nil {
				return struct{}{}, err
			}
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE recharge_requests
			 SET status = $1, admin_note = $2, reviewed_by = $3, reviewed_at = $4, updated_at = $4
			 WHERE id = $5`,
			status,
			emptyToNil(adminNote),
			emptyToNil(adminUsername),
			now,
			id,
		); err != nil {
			return struct{}{}, err
		}
		return struct{}{}, nil
	})
	return err
}

func (a *App) GetCustomerSummary(ctx context.Context, customerID int64) (*CustomerSummary, error) {
	customer, err := a.GetCustomer(ctx, customerID)
	if err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, nil
	}
	usage, err := queryOne[customerSummaryUsageRow](
		ctx,
		a.DB,
		`SELECT
		   COUNT(*) AS total_calls,
		   COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
		   COALESCE(SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_calls,
		   COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
		   COALESCE(SUM(prompt_cache_hit_tokens), 0) AS prompt_cache_hit_tokens,
		   COALESCE(SUM(COALESCE(prompt_cache_miss_tokens, prompt_tokens, 0)), 0) AS prompt_cache_miss_tokens,
		   COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
		   COALESCE(SUM(total_tokens), 0) AS total_tokens,
		   COALESCE(SUM(cost_cents), 0) AS total_cost_cents,
		   COALESCE(SUM(
		     CASE WHEN call_logs.status = 'succeeded' THEN
		       `+upstreamCostSQL+`
		     ELSE 0 END
		   ), 0) AS cost_micro_cents
		 FROM call_logs
		 JOIN model_configs ON model_configs.id = call_logs.model_id
		 WHERE customer_id = $1`,
		customerID,
	)
	if err != nil {
		return nil, err
	}
	finance, err := queryOne[customerSummaryFinanceRow](
		ctx,
		a.DB,
		`SELECT
		   COALESCE(SUM(CASE WHEN type = 'recharge' THEN amount_cents ELSE 0 END), 0) AS total_recharge_cents
		 FROM balance_ledger
		 WHERE customer_id = $1`,
		customerID,
	)
	if err != nil {
		return nil, err
	}
	keyStats, err := queryOne[customerSummaryKeyStatsRow](
		ctx,
		a.DB,
		`SELECT
		   COUNT(*) AS total_keys,
		   COALESCE(SUM(CASE WHEN is_active = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS active_keys
		 FROM api_keys
		 WHERE customer_id = $1 AND deleted_at IS NULL`,
		customerID,
	)
	if err != nil {
		return nil, err
	}
	return &CustomerSummary{
		Customer: *customer,
		Usage: map[string]int64{
			"total_calls":              valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.TotalCalls }),
			"succeeded_calls":          valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.SucceededCalls }),
			"failed_calls":             valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.FailedCalls }),
			"prompt_tokens":            valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.PromptTokens }),
			"prompt_cache_hit_tokens":  valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.PromptCacheHitTokens }),
			"prompt_cache_miss_tokens": valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.PromptCacheMissTokens }),
			"completion_tokens":        valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.CompletionTokens }),
			"total_tokens":             valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.TotalTokens }),
			"total_cost_cents":         valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.TotalCostCents }),
			"cost_micro_cents":         valueOrZero(usage, func(v *customerSummaryUsageRow) int64 { return v.CostMicroCents }),
		},
		Finance: map[string]int64{
			"total_recharge_cents": valueOrZero(finance, func(v *customerSummaryFinanceRow) int64 { return v.TotalRechargeCents }),
		},
		KeyStats: map[string]int64{
			"total_keys":  valueOrZero(keyStats, func(v *customerSummaryKeyStatsRow) int64 { return v.TotalKeys }),
			"active_keys": valueOrZero(keyStats, func(v *customerSummaryKeyStatsRow) int64 { return v.ActiveKeys }),
		},
	}, nil
}

func trimRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

func valueOrZero[T any](value *T, read func(*T) int64) int64 {
	if value == nil {
		return 0
	}
	return read(value)
}

func (a *App) HasAdmins(ctx context.Context) (bool, error) {
	row, err := queryOne[queryCountRow](ctx, a.DB, "SELECT COUNT(*) AS count FROM admins")
	if err != nil {
		return false, err
	}
	return row != nil && row.Count > 0, nil
}

func (a *App) GetUpstreamChannel(ctx context.Context, id int64) (*UpstreamChannel, error) {
	return queryOne[UpstreamChannel](
		ctx,
		a.DB,
		upstreamChannelSelectSQL+" WHERE id = $1 AND deleted_at IS NULL",
		id,
	)
}

func (a *App) ListUpstreamChannels(ctx context.Context, includeDeleted bool) ([]UpstreamChannel, error) {
	if includeDeleted {
		return queryMany[UpstreamChannel](ctx, a.DB, upstreamChannelSelectSQL+" ORDER BY priority ASC, id ASC")
	}
	return queryMany[UpstreamChannel](ctx, a.DB, upstreamChannelSelectSQL+" WHERE deleted_at IS NULL ORDER BY priority ASC, id ASC")
}

type UpstreamChannelWithKey struct {
	UpstreamChannel
	FullAPIKey          string `json:"full_api_key"`
	APIKeyStatusMessage string `json:"api_key_status_message"`
}

func (a *App) ListUpstreamChannelsForAdmin(ctx context.Context, includeDeleted bool) ([]UpstreamChannelWithKey, error) {
	channels, err := a.ListUpstreamChannels(ctx, includeDeleted)
	if err != nil {
		return nil, err
	}
	items := make([]UpstreamChannelWithKey, 0, len(channels))
	for _, channel := range channels {
		fullKey, statusMessage := a.getAdminUpstreamChannelAPIKeyState(channel)
		items = append(items, UpstreamChannelWithKey{
			UpstreamChannel:     channel,
			FullAPIKey:          fullKey,
			APIKeyStatusMessage: statusMessage,
		})
	}
	return items, nil
}

type UpsertModelInput struct {
	PublicName                    string
	UpstreamName                  string
	Provider                      string
	CacheHitInputPriceYuan        any
	InputPriceYuan                any
	OutputPriceYuan               any
	UpstreamCacheHitInputCostYuan any
	UpstreamInputCostYuan         any
	UpstreamOutputCostYuan        any
	IsActive                      bool
}

func (a *App) UpsertModel(ctx context.Context, input UpsertModelInput) error {
	now := nowISO()
	existing, err := a.GetModelByPublicName(ctx, input.PublicName)
	if err != nil {
		return err
	}
	provider, err := normalizeProvider(input.Provider)
	if err != nil {
		return err
	}
	cacheHitInputPriceYuan := input.CacheHitInputPriceYuan
	if strings.TrimSpace(fmt.Sprint(cacheHitInputPriceYuan)) == "" {
		cacheHitInputPriceYuan = input.InputPriceYuan
	}
	upstreamCacheHitInputCostYuan := input.UpstreamCacheHitInputCostYuan
	if strings.TrimSpace(fmt.Sprint(upstreamCacheHitInputCostYuan)) == "" {
		upstreamCacheHitInputCostYuan = input.UpstreamInputCostYuan
	}
	if strings.TrimSpace(fmt.Sprint(upstreamCacheHitInputCostYuan)) == "" {
		upstreamCacheHitInputCostYuan = 0
	}
	upstreamInputCostYuan := input.UpstreamInputCostYuan
	if strings.TrimSpace(fmt.Sprint(upstreamInputCostYuan)) == "" {
		upstreamInputCostYuan = 0
	}
	upstreamOutputCostYuan := input.UpstreamOutputCostYuan
	if strings.TrimSpace(fmt.Sprint(upstreamOutputCostYuan)) == "" {
		upstreamOutputCostYuan = 0
	}

	cacheHitInputPriceMicroCents, err := priceYuanToMicroCents(cacheHitInputPriceYuan)
	if err != nil {
		return err
	}
	inputPriceMicroCents, err := priceYuanToMicroCents(input.InputPriceYuan)
	if err != nil {
		return err
	}
	outputPriceMicroCents, err := priceYuanToMicroCents(input.OutputPriceYuan)
	if err != nil {
		return err
	}
	upstreamCacheHitInputCostMicroCents, err := priceYuanToMicroCents(upstreamCacheHitInputCostYuan)
	if err != nil {
		return err
	}
	upstreamInputCostMicroCents, err := priceYuanToMicroCents(upstreamInputCostYuan)
	if err != nil {
		return err
	}
	upstreamOutputCostMicroCents, err := priceYuanToMicroCents(upstreamOutputCostYuan)
	if err != nil {
		return err
	}

	values := []any{
		input.UpstreamName,
		provider,
		cacheHitInputPriceMicroCents,
		inputPriceMicroCents,
		outputPriceMicroCents,
		upstreamCacheHitInputCostMicroCents,
		upstreamInputCostMicroCents,
		upstreamOutputCostMicroCents,
		boolInt(input.IsActive),
		now,
	}

	if existing != nil {
		_, err = a.DB.Exec(
			ctx,
			`UPDATE model_configs
       SET upstream_name = $1,
           provider = $2,
           cache_hit_input_price_micro_cents_per_million = $3,
           input_price_micro_cents_per_million = $4,
           output_price_micro_cents_per_million = $5,
           upstream_cache_hit_input_cost_micro_cents_per_million = $6,
           upstream_input_cost_micro_cents_per_million = $7,
           upstream_output_cost_micro_cents_per_million = $8,
           is_active = $9,
           updated_at = $10
       WHERE public_name = $11`,
			append(values, input.PublicName)...,
		)
		return err
	}

	_, err = a.DB.Exec(
		ctx,
		`INSERT INTO model_configs (
       public_name, upstream_name, provider,
       cache_hit_input_price_micro_cents_per_million,
       input_price_micro_cents_per_million,
       output_price_micro_cents_per_million,
       upstream_cache_hit_input_cost_micro_cents_per_million,
       upstream_input_cost_micro_cents_per_million,
       upstream_output_cost_micro_cents_per_million,
       is_active, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
		append([]any{input.PublicName}, values...)...,
	)
	return err
}

type DeleteModelResult struct {
	Model ModelConfig `json:"model"`
	Mode  string      `json:"mode"`
}

func (a *App) DeleteModel(ctx context.Context, id int64) (*DeleteModelResult, error) {
	model, err := queryOne[ModelConfig](ctx, a.DB, modelConfigSelectSQL+" WHERE id = $1 AND deleted_at IS NULL", id)
	if err != nil {
		return nil, err
	}
	if model == nil {
		return nil, errors.New("模型不存在")
	}
	callLogs, err := queryOne[queryCountRow](ctx, a.DB, "SELECT COUNT(*) AS count FROM call_logs WHERE model_id = $1", id)
	if err != nil {
		return nil, err
	}
	reservations, err := queryOne[queryCountRow](ctx, a.DB, "SELECT COUNT(*) AS count FROM reservations WHERE model_id = $1", id)
	if err != nil {
		return nil, err
	}
	if valueOrZero(callLogs, func(v *queryCountRow) int64 { return v.Count }) > 0 ||
		valueOrZero(reservations, func(v *queryCountRow) int64 { return v.Count }) > 0 {
		if _, err := a.DB.Exec(
			ctx,
			"UPDATE model_configs SET is_active = 0, deleted_at = $1, updated_at = $1 WHERE id = $2",
			nowISO(),
			id,
		); err != nil {
			return nil, err
		}
		return &DeleteModelResult{Model: *model, Mode: "soft"}, nil
	}
	if _, err := a.DB.Exec(ctx, "DELETE FROM model_configs WHERE id = $1", id); err != nil {
		return nil, err
	}
	return &DeleteModelResult{Model: *model, Mode: "hard"}, nil
}

type UpsertUpstreamChannelInput struct {
	ID       int64
	Name     string
	Provider string
	Protocol string
	BaseURL  string
	APIKey   string
	Models   string
	Priority int64
	IsActive bool
}

func (a *App) UpsertUpstreamChannel(ctx context.Context, input UpsertUpstreamChannelInput) (*UpstreamChannel, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return nil, errors.New("渠道名称不能为空")
	}
	provider, err := normalizeProvider(input.Provider)
	if err != nil {
		return nil, err
	}
	protocol, err := normalizeChannelProtocol(input.Protocol)
	if err != nil {
		return nil, err
	}
	baseURL, err := normalizeChannelBaseURL(input.BaseURL)
	if err != nil {
		return nil, err
	}
	models := normalizeModelList(input.Models)
	priority := input.Priority
	if priority < 0 || priority > 100000 {
		return nil, errors.New("渠道优先级必须是 0 到 100000 之间的整数")
	}
	apiKey := strings.TrimSpace(input.APIKey)
	now := nowISO()

	if input.ID > 0 {
		existing, err := a.GetUpstreamChannel(ctx, input.ID)
		if err != nil {
			return nil, err
		}
		if existing == nil {
			return nil, errors.New("渠道不存在")
		}

		encryptedAPIKey := existing.EncryptedAPIKey
		apiKeyPreview := existing.APIKeyPreview
		if apiKey != "" {
			encryptedAPIKey, err = appcrypto.EncryptText(a.Config.KeyEncryptionSecret, apiKey)
			if err != nil {
				return nil, err
			}
			apiKeyPreview = channelKeyPreview(apiKey)
		}

		if _, err := a.DB.Exec(
			ctx,
			`UPDATE upstream_channels
       SET name = $1,
           provider = $2,
           protocol = $3,
           base_url = $4,
           encrypted_api_key = $5,
           api_key_preview = $6,
           models = $7,
           priority = $8,
           is_active = $9,
           updated_at = $10
       WHERE id = $11 AND deleted_at IS NULL`,
			name,
			provider,
			protocol,
			baseURL,
			encryptedAPIKey,
			apiKeyPreview,
			models,
			priority,
			boolInt(input.IsActive),
			now,
			input.ID,
		); err != nil {
			return nil, err
		}
		return a.GetUpstreamChannel(ctx, input.ID)
	}

	if apiKey == "" {
		return nil, errors.New("新建渠道必须填写 API Key")
	}
	encryptedAPIKey, err := appcrypto.EncryptText(a.Config.KeyEncryptionSecret, apiKey)
	if err != nil {
		return nil, err
	}
	row, err := queryOne[struct {
		ID int64 `db:"id"`
	}](
		ctx,
		a.DB,
		`INSERT INTO upstream_channels (
       name, provider, protocol, base_url, encrypted_api_key, api_key_preview,
       models, priority, is_active, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING id`,
		name,
		provider,
		protocol,
		baseURL,
		encryptedAPIKey,
		channelKeyPreview(apiKey),
		models,
		priority,
		boolInt(input.IsActive),
		now,
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("创建渠道失败")
	}
	return a.GetUpstreamChannel(ctx, row.ID)
}

func (a *App) SetUpstreamChannelActive(ctx context.Context, id int64, active bool) error {
	_, err := a.DB.Exec(
		ctx,
		"UPDATE upstream_channels SET is_active = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL",
		boolInt(active),
		nowISO(),
		id,
	)
	return err
}

func (a *App) DeleteUpstreamChannel(ctx context.Context, id int64) error {
	_, err := a.DB.Exec(
		ctx,
		"UPDATE upstream_channels SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL",
		nowISO(),
		id,
	)
	return err
}

func (a *App) UpdateUpstreamChannelTestResult(ctx context.Context, id int64, status, message string) error {
	_, err := a.DB.Exec(
		ctx,
		`UPDATE upstream_channels
		 SET last_test_at = $1,
		     last_test_status = $2,
		     last_test_message = $3,
		     updated_at = $1
		 WHERE id = $4`,
		nowISO(),
		status,
		trimRunes(message, 1000),
		id,
	)
	return err
}

func (a *App) ListCallLogs(ctx context.Context, limit int64) ([]CallLogRow, error) {
	if limit <= 0 {
		limit = 100
	}
	return queryMany[CallLogRow](
		ctx,
		a.DB,
		`SELECT
		   call_logs.id,
		   call_logs.customer_id,
		   call_logs.api_key_id,
		   call_logs.model_id,
		   call_logs.reservation_id,
		   COALESCE(call_logs.request_id, '') AS request_id,
		   call_logs.stream,
		   call_logs.status,
		   call_logs.http_status,
		   call_logs.upstream_channel_id,
		   COALESCE(call_logs.upstream_channel_name, '') AS upstream_channel_name,
		   call_logs.prompt_tokens,
		   call_logs.prompt_cache_hit_tokens,
		   call_logs.prompt_cache_miss_tokens,
		   call_logs.completion_tokens,
		   call_logs.total_tokens,
		   call_logs.cost_cents,
		   COALESCE(call_logs.error_message, '') AS error_message,
		   call_logs.created_at,
		   COALESCE(call_logs.completed_at, '') AS completed_at,
		   customers.name AS customer_name,
		   api_keys.key_preview,
		   model_configs.public_name AS model_name
		 FROM call_logs
		 JOIN customers ON customers.id = call_logs.customer_id
		 JOIN api_keys ON api_keys.id = call_logs.api_key_id
		 JOIN model_configs ON model_configs.id = call_logs.model_id
		 ORDER BY call_logs.id DESC
		 LIMIT $1`,
		limit,
	)
}

func (a *App) CreateAdminOperationLog(ctx context.Context, input AdminOperationLog) error {
	_, err := a.DB.Exec(ctx, `INSERT INTO admin_operation_logs (
      admin_id, admin_username, action, target_type, target_id, details, ip, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		input.AdminID,
		emptyToFallback(input.AdminUsername, "unknown"),
		input.Action,
		emptyToNil(input.TargetType),
		input.TargetID,
		emptyToNil(input.Details),
		emptyToNil(input.IP),
		nowISO(),
	)
	return err
}

func (a *App) ListAdminOperationLogs(ctx context.Context, limit int64) ([]AdminOperationLog, error) {
	return queryMany[AdminOperationLog](
		ctx,
		a.DB,
		`SELECT
		   id,
		   admin_id,
		   COALESCE(admin_username, '') AS admin_username,
		   action,
		   COALESCE(target_type, '') AS target_type,
		   target_id,
		   COALESCE(details, '') AS details,
		   COALESCE(ip, '') AS ip,
		   created_at
		 FROM admin_operation_logs
		 ORDER BY id DESC
		 LIMIT $1`,
		limit,
	)
}

func (a *App) AuthenticateAPIKey(ctx context.Context, rawKey string) (*AuthContext, error) {
	type authRow struct {
		APIKeyID           int64  `db:"api_key_id"`
		CustomerID         int64  `db:"customer_id"`
		Name               string `db:"name"`
		KeyHash            string `db:"key_hash"`
		KeyPreview         string `db:"key_preview"`
		EncryptedKey       string `db:"encrypted_key"`
		RateLimitPerMinute int64  `db:"rate_limit_per_minute"`
		DailyQuotaCents    int64  `db:"daily_quota_cents"`
		MonthlyQuotaCents  int64  `db:"monthly_quota_cents"`
		TotalQuotaCents    int64  `db:"total_quota_cents"`
		AllowedModels      string `db:"allowed_models"`
		MaxTokensLimit     int64  `db:"max_tokens_limit"`
		IsActive           int64  `db:"is_active"`
		CreatedAt          string `db:"created_at"`
		LastUsedAt         string `db:"last_used_at"`
		DeletedAt          string `db:"deleted_at"`
		CustomerRowID      int64  `db:"id"`
		CustomerName       string `db:"customer_name"`
		GroupID            int64  `db:"group_id"`
		GroupName          string `db:"group_name"`
		PriceMultiplierBPS int64  `db:"price_multiplier_bps"`
		LoginUsername      string `db:"login_username"`
		LoginPasswordHash  string `db:"login_password_hash"`
		LoginFrozen        int64  `db:"login_frozen"`
		LastLoginAt        string `db:"last_login_at"`
		BalanceCents       int64  `db:"balance_cents"`
		FrozenCents        int64  `db:"frozen_cents"`
		CustomerIsActive   int64  `db:"customer_is_active"`
		CustomerCreatedAt  string `db:"customer_created_at"`
	}

	row, err := queryOne[authRow](
		ctx,
		a.DB,
		`SELECT
		   api_keys.id AS api_key_id,
		   api_keys.customer_id,
		   api_keys.name,
		   api_keys.key_hash,
		   api_keys.key_preview,
		   COALESCE(api_keys.encrypted_key, '') AS encrypted_key,
		   api_keys.rate_limit_per_minute,
		   api_keys.daily_quota_cents,
		   api_keys.monthly_quota_cents,
		   api_keys.total_quota_cents,
		   COALESCE(api_keys.allowed_models, '') AS allowed_models,
		   api_keys.max_tokens_limit,
		   api_keys.is_active,
		   api_keys.created_at,
		   COALESCE(api_keys.last_used_at, '') AS last_used_at,
		   COALESCE(api_keys.deleted_at, '') AS deleted_at,
		   customers.id,
		   customers.name AS customer_name,
		   customers.group_id,
		   COALESCE(customer_groups.name, '默认分组') AS group_name,
		   COALESCE(customer_groups.price_multiplier_bps, 10000) AS price_multiplier_bps,
		   COALESCE(customers.login_username, '') AS login_username,
		   COALESCE(customers.login_password_hash, '') AS login_password_hash,
		   customers.login_frozen,
		   COALESCE(customers.last_login_at, '') AS last_login_at,
		   customers.balance_cents,
		   customers.frozen_cents,
		   customers.is_active AS customer_is_active,
		   customers.created_at AS customer_created_at
		 FROM api_keys
		 JOIN customers ON customers.id = api_keys.customer_id
		 LEFT JOIN customer_groups ON customer_groups.id = customers.group_id
		 WHERE api_keys.key_hash = $1
		   AND api_keys.is_active = 1
		   AND api_keys.deleted_at IS NULL
		   AND customers.is_active = 1`,
		appcrypto.HashAPIKey(rawKey),
	)
	if err != nil || row == nil {
		return nil, err
	}
	if _, err := a.DB.Exec(ctx, "UPDATE api_keys SET last_used_at = $1 WHERE id = $2", nowISO(), row.APIKeyID); err != nil {
		return nil, err
	}
	return &AuthContext{
		Customer: Customer{
			ID:                 row.CustomerRowID,
			Name:               row.CustomerName,
			GroupID:            row.GroupID,
			GroupName:          row.GroupName,
			PriceMultiplierBPS: row.PriceMultiplierBPS,
			LoginUsername:      row.LoginUsername,
			LoginPasswordHash:  row.LoginPasswordHash,
			LoginFrozen:        row.LoginFrozen,
			LastLoginAt:        row.LastLoginAt,
			BalanceCents:       row.BalanceCents,
			FrozenCents:        row.FrozenCents,
			IsActive:           row.CustomerIsActive,
			CreatedAt:          row.CustomerCreatedAt,
		},
		APIKey: APIKey{
			ID:                 row.APIKeyID,
			CustomerID:         row.CustomerID,
			Name:               row.Name,
			KeyHash:            row.KeyHash,
			KeyPreview:         row.KeyPreview,
			EncryptedKey:       row.EncryptedKey,
			RateLimitPerMinute: row.RateLimitPerMinute,
			DailyQuotaCents:    row.DailyQuotaCents,
			MonthlyQuotaCents:  row.MonthlyQuotaCents,
			TotalQuotaCents:    row.TotalQuotaCents,
			AllowedModels:      row.AllowedModels,
			MaxTokensLimit:     row.MaxTokensLimit,
			IsActive:           row.IsActive,
			CreatedAt:          row.CreatedAt,
			LastUsedAt:         row.LastUsedAt,
			DeletedAt:          row.DeletedAt,
		},
	}, nil
}

func (a *App) ListActiveUpstreamChannelsForModel(ctx context.Context, model ModelConfig, protocol string) ([]UpstreamChannel, error) {
	if protocol == "" {
		protocol = "openai-compatible"
	}
	now := nowISO()
	rows, err := queryMany[UpstreamChannel](
		ctx,
		a.DB,
		upstreamChannelSelectSQL+` WHERE is_active = 1
		   AND deleted_at IS NULL
		   AND provider = $1
		   AND protocol = $2
		   AND (cooldown_until IS NULL OR cooldown_until <= $3)
		 ORDER BY priority ASC, total_requests ASC, total_failures ASC, id ASC`,
		model.Provider,
		protocol,
		now,
	)
	if err != nil {
		return nil, err
	}
	items := make([]UpstreamChannel, 0, len(rows))
	for _, row := range rows {
		if strings.TrimSpace(row.Models) == "" {
			items = append(items, row)
			continue
		}
		for _, item := range strings.Split(row.Models, ",") {
			if strings.TrimSpace(item) == model.PublicName {
				items = append(items, row)
				break
			}
		}
	}
	return items, nil
}

func (a *App) GetUpstreamChannelAPIKey(channel UpstreamChannel) (string, error) {
	if channel.EncryptedAPIKey == "" {
		return "", nil
	}
	return appcrypto.DecryptText(a.Config.KeyEncryptionSecret, channel.EncryptedAPIKey)
}

func (a *App) getAdminUpstreamChannelAPIKeyState(channel UpstreamChannel) (string, string) {
	if channel.EncryptedAPIKey == "" {
		return "", ""
	}
	fullKey, err := a.GetUpstreamChannelAPIKey(channel)
	if err != nil {
		return "", upstreamChannelKeyUnavailableMessage
	}
	return fullKey, ""
}

func (a *App) ReserveBalance(
	ctx context.Context,
	customerID, apiKeyID int64,
	model ModelConfig,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) (*Reservation, error) {
	return withTx(ctx, a.DB, func(tx pgx.Tx) (*Reservation, error) {
		customer, err := queryOne[Customer](ctx, tx, customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE", customerID)
		if err != nil {
			return nil, err
		}
		if customer == nil {
			return nil, errors.New("客户不存在")
		}
		if customer.IsActive == 0 {
			return nil, errors.New("客户已禁用")
		}
		priceMultiplierBPS, err := customerPriceMultiplierBPS(ctx, tx, *customer)
		if err != nil {
			return nil, err
		}
		estimatedMicroCents := CostMicroCents(
			estimatedPromptTokens,
			estimatedCompletionTokens,
			model.InputPriceMicroCentsPerMillion,
			model.OutputPriceMicroCentsPerMillion,
		)
		reservedCents := MicroCentsToBillableCents(ceilDivInt64(estimatedMicroCents*priceMultiplierBPS, 10_000))
		if customer.BalanceCents < reservedCents {
			return nil, fmt.Errorf(
				"余额不足：需要预扣 ¥%s，当前可用 ¥%s",
				centsToYuan(reservedCents),
				centsToYuan(customer.BalanceCents),
			)
		}

		nextBalance := customer.BalanceCents - reservedCents
		nextFrozen := customer.FrozenCents + reservedCents
		if _, err := tx.Exec(
			ctx,
			"UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
			nextBalance,
			nextFrozen,
			customerID,
		); err != nil {
			return nil, err
		}

		reservation, err := queryOne[Reservation](
			ctx,
			tx,
			`INSERT INTO reservations (
			   customer_id, api_key_id, model_id, status,
			   estimated_prompt_tokens, estimated_completion_tokens,
			   reserved_cents, created_at
			 ) VALUES ($1, $2, $3, 'reserved', $4, $5, $6, $7)
			 RETURNING *`,
			customerID,
			apiKeyID,
			model.ID,
			estimatedPromptTokens,
			estimatedCompletionTokens,
			reservedCents,
			nowISO(),
		)
		if err != nil {
			return nil, err
		}
		if reservation == nil {
			return nil, errors.New("创建预扣记录失败")
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO balance_ledger (
			   customer_id, type, amount_cents, balance_after_cents,
			   reservation_id, note, created_at
			 ) VALUES ($1, 'reserve', $2, $3, $4, $5, $6)`,
			customerID,
			-reservedCents,
			nextBalance,
			reservation.ID,
			"预扣 "+model.PublicName,
			nowISO(),
		); err != nil {
			return nil, err
		}
		return reservation, nil
	})
}

func (a *App) SettleReservation(
	ctx context.Context,
	reservationID int64,
	promptTokens, promptCacheHitTokens, promptCacheMissTokens, completionTokens int64,
	model ModelConfig,
) (int64, error) {
	return withTx(ctx, a.DB, func(tx pgx.Tx) (int64, error) {
		reservation, err := queryOne[Reservation](ctx, tx, "SELECT * FROM reservations WHERE id = $1 FOR UPDATE", reservationID)
		if err != nil {
			return 0, err
		}
		if reservation == nil {
			return 0, errors.New("预扣记录不存在")
		}
		if reservation.Status != "reserved" {
			if reservation.ActualCents != nil {
				return *reservation.ActualCents, nil
			}
			return 0, nil
		}
		customer, err := queryOne[Customer](ctx, tx, customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE", reservation.CustomerID)
		if err != nil {
			return 0, err
		}
		if customer == nil {
			return 0, errors.New("客户不存在")
		}
		priceMultiplierBPS, err := customerPriceMultiplierBPS(ctx, tx, *customer)
		if err != nil {
			return 0, err
		}

		if promptCacheHitTokens < 0 {
			promptCacheHitTokens = 0
		}
		if promptCacheMissTokens < 0 {
			promptCacheMissTokens = promptTokens - promptCacheHitTokens
		}
		if promptCacheMissTokens < 0 {
			promptCacheMissTokens = 0
		}

		actualMicroCents := CostMicroCentsDetailed(
			promptCacheHitTokens,
			promptCacheMissTokens,
			completionTokens,
			model.CacheHitInputPriceMicroCentsPerMillion,
			model.InputPriceMicroCentsPerMillion,
			model.OutputPriceMicroCentsPerMillion,
		)
		actualCents := minInt64(
			reservation.ReservedCents,
			MicroCentsToBillableCents(ceilDivInt64(actualMicroCents*priceMultiplierBPS, 10_000)),
		)
		refundCents := reservation.ReservedCents - actualCents
		nextBalance := customer.BalanceCents + refundCents
		nextFrozen := customer.FrozenCents - reservation.ReservedCents
		if nextFrozen < 0 {
			nextFrozen = 0
		}

		if _, err := tx.Exec(
			ctx,
			"UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
			nextBalance,
			nextFrozen,
			customer.ID,
		); err != nil {
			return 0, err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE reservations
			 SET status = 'settled',
			     actual_prompt_tokens = $1,
			     actual_completion_tokens = $2,
			     actual_cents = $3,
			     settled_at = $4
			 WHERE id = $5`,
			promptTokens,
			completionTokens,
			actualCents,
			nowISO(),
			reservation.ID,
		); err != nil {
			return 0, err
		}
		if refundCents > 0 {
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO balance_ledger (
				   customer_id, type, amount_cents, balance_after_cents,
				   reservation_id, note, created_at
				 ) VALUES ($1, 'refund', $2, $3, $4, $5, $6)`,
				reservation.CustomerID,
				refundCents,
				nextBalance,
				reservation.ID,
				"按实际 token 退回预扣差额",
				nowISO(),
			); err != nil {
				return 0, err
			}
		}
		return actualCents, nil
	})
}

func (a *App) ReleaseReservation(ctx context.Context, reservationID int64, note string) error {
	if strings.TrimSpace(note) == "" {
		note = "请求失败，释放预扣"
	}
	_, err := withTx(ctx, a.DB, func(tx pgx.Tx) (struct{}, error) {
		reservation, err := queryOne[Reservation](ctx, tx, "SELECT * FROM reservations WHERE id = $1 FOR UPDATE", reservationID)
		if err != nil {
			return struct{}{}, err
		}
		if reservation == nil || reservation.Status != "reserved" {
			return struct{}{}, nil
		}
		customer, err := queryOne[Customer](ctx, tx, customerForUpdateSelectSQL+" WHERE customers.id = $1 FOR UPDATE", reservation.CustomerID)
		if err != nil {
			return struct{}{}, err
		}
		if customer == nil {
			return struct{}{}, errors.New("客户不存在")
		}

		nextBalance := customer.BalanceCents + reservation.ReservedCents
		nextFrozen := customer.FrozenCents - reservation.ReservedCents
		if nextFrozen < 0 {
			nextFrozen = 0
		}
		if _, err := tx.Exec(
			ctx,
			"UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
			nextBalance,
			nextFrozen,
			customer.ID,
		); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(
			ctx,
			"UPDATE reservations SET status = 'released', settled_at = $1 WHERE id = $2",
			nowISO(),
			reservation.ID,
		); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO balance_ledger (
			   customer_id, type, amount_cents, balance_after_cents,
			   reservation_id, note, created_at
			 ) VALUES ($1, 'release', $2, $3, $4, $5, $6)`,
			customer.ID,
			reservation.ReservedCents,
			nextBalance,
			reservation.ID,
			note,
			nowISO(),
		); err != nil {
			return struct{}{}, err
		}
		return struct{}{}, nil
	})
	return err
}

func (a *App) CleanupStuckReservations(ctx context.Context, maxAgeMinutes int) (int, error) {
	if maxAgeMinutes <= 0 {
		maxAgeMinutes = a.Config.StuckReservationMinutes
	}
	cutoff := time.Now().Add(-time.Duration(maxAgeMinutes) * time.Minute).UTC().Format(time.RFC3339Nano)
	reservations, err := queryMany[Reservation](
		ctx,
		a.DB,
		"SELECT * FROM reservations WHERE status = 'reserved' AND created_at < $1 ORDER BY id LIMIT 100",
		cutoff,
	)
	if err != nil {
		return 0, err
	}
	for _, reservation := range reservations {
		if err := a.ReleaseReservation(ctx, reservation.ID, "超时未结算，自动释放预扣"); err != nil {
			return 0, err
		}
	}
	return len(reservations), nil
}

func (a *App) CreateCallLog(
	ctx context.Context,
	customerID, apiKeyID, modelID int64,
	reservationID *int64,
	requestID string,
	stream bool,
	status string,
	httpStatus *int64,
) (int64, error) {
	row, err := queryOne[struct {
		ID int64 `db:"id"`
	}](
		ctx,
		a.DB,
		`INSERT INTO call_logs (
		   customer_id, api_key_id, model_id, reservation_id, request_id,
		   stream, status, http_status, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		 RETURNING id`,
		customerID,
		apiKeyID,
		modelID,
		reservationID,
		emptyToNil(requestID),
		boolInt(stream),
		status,
		httpStatus,
		nowISO(),
	)
	if err != nil {
		return 0, err
	}
	if row == nil {
		return 0, errors.New("创建调用日志失败")
	}
	return row.ID, nil
}

type FinishCallLogInput struct {
	Status                string
	HTTPStatus            *int64
	PromptTokens          *int64
	PromptCacheHitTokens  *int64
	PromptCacheMissTokens *int64
	CompletionTokens      *int64
	TotalTokens           *int64
	CostCents             *int64
	ErrorMessage          string
	UpstreamChannelID     *int64
	UpstreamChannelName   string
}

func (a *App) FinishCallLog(ctx context.Context, id int64, input FinishCallLogInput) error {
	_, err := a.DB.Exec(
		ctx,
		`UPDATE call_logs
		 SET status = $1,
		     http_status = $2,
		     upstream_channel_id = $3,
		     upstream_channel_name = $4,
		     prompt_tokens = $5,
		     prompt_cache_hit_tokens = $6,
		     prompt_cache_miss_tokens = $7,
		     completion_tokens = $8,
		     total_tokens = $9,
		     cost_cents = $10,
		     error_message = $11,
		     completed_at = $12
		 WHERE id = $13`,
		input.Status,
		input.HTTPStatus,
		input.UpstreamChannelID,
		emptyToNil(input.UpstreamChannelName),
		input.PromptTokens,
		input.PromptCacheHitTokens,
		input.PromptCacheMissTokens,
		input.CompletionTokens,
		input.TotalTokens,
		input.CostCents,
		emptyToNil(strings.TrimSpace(input.ErrorMessage)),
		nowISO(),
		id,
	)
	return err
}

func (a *App) RecordUpstreamChannelSuccess(ctx context.Context, id int64, latencyMs *int64) error {
	_, err := a.DB.Exec(
		ctx,
		`UPDATE upstream_channels
		 SET last_test_at = $1,
		     last_test_status = 'succeeded',
		     last_test_message = '请求成功',
		     consecutive_failures = 0,
		     cooldown_until = NULL,
		     total_requests = total_requests + 1,
		     last_latency_ms = COALESCE($2, last_latency_ms),
		     avg_latency_ms = CASE
		       WHEN $2::BIGINT IS NULL THEN avg_latency_ms
		       WHEN avg_latency_ms <= 0 THEN $2::BIGINT
		       ELSE ((avg_latency_ms * 9 + $2::BIGINT) / 10)::BIGINT
		     END,
		     updated_at = $1
		 WHERE id = $3`,
		nowISO(),
		latencyMs,
		id,
	)
	return err
}

type RecordUpstreamChannelFailureInput struct {
	ID              int64
	Message         string
	CooldownMinutes int64
	Timeout         bool
	LatencyMs       *int64
}

func (a *App) RecordUpstreamChannelFailure(ctx context.Context, input RecordUpstreamChannelFailureInput) error {
	now := time.Now().UTC()
	cooldownUntil := now.Add(time.Duration(input.CooldownMinutes) * time.Minute).Format(time.RFC3339Nano)
	_, err := a.DB.Exec(
		ctx,
		`UPDATE upstream_channels
		 SET last_test_at = $1,
		     last_test_status = 'failed',
		     last_test_message = $2,
		     consecutive_failures = consecutive_failures + 1,
		     cooldown_until = $3,
		     total_requests = total_requests + 1,
		     total_failures = total_failures + 1,
		     total_timeouts = total_timeouts + $4,
		     last_latency_ms = COALESCE($5, last_latency_ms),
		     updated_at = $1
		 WHERE id = $6`,
		now.Format(time.RFC3339Nano),
		input.Message,
		cooldownUntil,
		boolInt(input.Timeout),
		input.LatencyMs,
		input.ID,
	)
	return err
}

func (a *App) ValidateAPIKeyRequestLimits(
	ctx context.Context,
	apiKey APIKey,
	model ModelConfig,
	customer Customer,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) error {
	allowedModels := normalizeModelList(apiKey.AllowedModels)
	if allowedModels != "" {
		allowed := false
		for _, item := range strings.Split(allowedModels, ",") {
			if strings.TrimSpace(item) == model.PublicName {
				allowed = true
				break
			}
		}
		if !allowed {
			return fmt.Errorf("该 API Key 不允许调用模型：%s", model.PublicName)
		}
	}
	if apiKey.MaxTokensLimit > 0 && estimatedCompletionTokens > apiKey.MaxTokensLimit {
		return fmt.Errorf("max_tokens 超过该 API Key 上限：%d", apiKey.MaxTokensLimit)
	}
	priceMultiplierBPS := customer.PriceMultiplierBPS
	if priceMultiplierBPS <= 0 {
		priceMultiplierBPS = 10_000
	}
	estimatedMicroCents := CostMicroCents(
		estimatedPromptTokens,
		estimatedCompletionTokens,
		model.InputPriceMicroCentsPerMillion,
		model.OutputPriceMicroCentsPerMillion,
	)
	estimatedCents := MicroCentsToBillableCents(ceilDivInt64(estimatedMicroCents*priceMultiplierBPS, 10_000))
	usage, err := a.GetAPIKeyUsage(ctx, apiKey.ID)
	if err != nil {
		return err
	}
	checks := []struct {
		Name  string
		Limit int64
		Used  int64
	}{
		{Name: "每日额度", Limit: apiKey.DailyQuotaCents, Used: usage.TodayCents},
		{Name: "每月额度", Limit: apiKey.MonthlyQuotaCents, Used: usage.MonthCents},
		{Name: "总额度", Limit: apiKey.TotalQuotaCents, Used: usage.TotalCents},
	}
	for _, check := range checks {
		if check.Limit > 0 && check.Used+estimatedCents > check.Limit {
			return fmt.Errorf(
				"%s不足：剩余 ¥%s，本次预计需要 ¥%s",
				check.Name,
				centsToYuan(maxInt64(0, check.Limit-check.Used)),
				centsToYuan(estimatedCents),
			)
		}
	}
	return nil
}

func (a *App) GetChannelMonitorSettings(ctx context.Context) (*ChannelMonitorSettings, error) {
	existing, err := queryOne[ChannelMonitorSettings](ctx, a.DB, "SELECT * FROM channel_monitor_settings WHERE id = 1")
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return existing, nil
	}
	created, err := queryOne[ChannelMonitorSettings](
		ctx,
		a.DB,
		`INSERT INTO channel_monitor_settings (
		   id, enabled, interval_minutes, last_total, last_succeeded,
		   last_failed, updated_at
		 ) VALUES (1, 0, 5, 0, 0, 0, $1)
		 RETURNING *`,
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if created == nil {
		return nil, errors.New("创建渠道监控设置失败")
	}
	return created, nil
}

func (a *App) UpdateChannelMonitorSettings(ctx context.Context, enabled bool, intervalMinutes int64) (*ChannelMonitorSettings, error) {
	if intervalMinutes < 1 || intervalMinutes > 1440 {
		return nil, errors.New("自动检测间隔必须是 1 到 1440 分钟之间的整数")
	}
	if _, err := a.GetChannelMonitorSettings(ctx); err != nil {
		return nil, err
	}
	row, err := queryOne[ChannelMonitorSettings](
		ctx,
		a.DB,
		`UPDATE channel_monitor_settings
		 SET enabled = $1, interval_minutes = $2, updated_at = $3
		 WHERE id = 1
		 RETURNING *`,
		boolInt(enabled),
		intervalMinutes,
		nowISO(),
	)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, errors.New("保存渠道监控设置失败")
	}
	return row, nil
}

func (a *App) RecordChannelMonitorRun(ctx context.Context, total, succeeded, failed int64) error {
	if _, err := a.GetChannelMonitorSettings(ctx); err != nil {
		return err
	}
	_, err := a.DB.Exec(
		ctx,
		`UPDATE channel_monitor_settings
		 SET last_run_at = $1,
		     last_total = $2,
		     last_succeeded = $3,
		     last_failed = $4,
		     updated_at = $1
		 WHERE id = 1`,
		nowISO(),
		total,
		succeeded,
		failed,
	)
	return err
}

func customerPriceMultiplierBPS(ctx context.Context, q sqlQuerier, customer Customer) (int64, error) {
	if customer.GroupID > 0 {
		row, err := queryOne[struct {
			PriceMultiplierBPS int64 `db:"price_multiplier_bps"`
		}](ctx, q, "SELECT price_multiplier_bps FROM customer_groups WHERE id = $1", customer.GroupID)
		if err != nil {
			return 0, err
		}
		if row != nil && row.PriceMultiplierBPS > 0 {
			return row.PriceMultiplierBPS, nil
		}
	}
	if customer.PriceMultiplierBPS > 0 {
		return customer.PriceMultiplierBPS, nil
	}
	return 10_000, nil
}

func ceilDivInt64(value, divisor int64) int64 {
	if divisor <= 0 {
		return 0
	}
	if value <= 0 {
		return 0
	}
	return (value + divisor - 1) / divisor
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func emptyToFallback(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func emptyToNil(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func int64FromDB(value any) int64 {
	switch v := value.(type) {
	case int64:
		return v
	case int32:
		return int64(v)
	case int:
		return int64(v)
	case float64:
		return int64(v)
	case nil:
		return 0
	default:
		text := strings.TrimSpace(fmt.Sprint(v))
		n, _ := strconv.ParseInt(text, 10, 64)
		return n
	}
}
