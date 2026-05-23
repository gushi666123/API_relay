package relay

type Admin struct {
	ID           int64  `db:"id" json:"id"`
	Username     string `db:"username" json:"username"`
	PasswordHash string `db:"password_hash" json:"password_hash"`
	CreatedAt    string `db:"created_at" json:"created_at"`
}

type AdminOperationLog struct {
	ID            int64  `db:"id" json:"id"`
	AdminID       *int64 `db:"admin_id" json:"admin_id"`
	AdminUsername string `db:"admin_username" json:"admin_username"`
	Action        string `db:"action" json:"action"`
	TargetType    string `db:"target_type" json:"target_type"`
	TargetID      *int64 `db:"target_id" json:"target_id"`
	Details       string `db:"details" json:"details"`
	IP            string `db:"ip" json:"ip"`
	CreatedAt     string `db:"created_at" json:"created_at"`
}

type Customer struct {
	ID                         int64  `db:"id" json:"id"`
	Name                       string `db:"name" json:"name"`
	GroupID                    int64  `db:"group_id" json:"group_id"`
	GroupName                  string `db:"group_name" json:"group_name"`
	PriceMultiplierBPS         int64  `db:"price_multiplier_bps" json:"price_multiplier_bps"`
	LoginUsername              string `db:"login_username" json:"login_username"`
	LoginPasswordHash          string `db:"login_password_hash" json:"login_password_hash"`
	LoginFrozen                int64  `db:"login_frozen" json:"login_frozen"`
	EmailVerified              int64  `db:"email_verified" json:"email_verified"`
	EmailVerificationToken     string `db:"email_verification_token" json:"email_verification_token"`
	EmailVerificationExpiresAt string `db:"email_verification_expires_at" json:"email_verification_expires_at"`
	LastLoginAt                string `db:"last_login_at" json:"last_login_at"`
	BalanceCents               int64  `db:"balance_cents" json:"balance_cents"`
	FrozenCents                int64  `db:"frozen_cents" json:"frozen_cents"`
	IsActive                   int64  `db:"is_active" json:"is_active"`
	CreatedAt                  string `db:"created_at" json:"created_at"`
}

type CustomerGroup struct {
	ID                 int64  `db:"id" json:"id"`
	Name               string `db:"name" json:"name"`
	PriceMultiplierBPS int64  `db:"price_multiplier_bps" json:"price_multiplier_bps"`
	IsDefault          int64  `db:"is_default" json:"is_default"`
	CreatedAt          string `db:"created_at" json:"created_at"`
	UpdatedAt          string `db:"updated_at" json:"updated_at"`
}

type APIKey struct {
	ID                 int64  `db:"id" json:"id"`
	CustomerID         int64  `db:"customer_id" json:"customer_id"`
	Name               string `db:"name" json:"name"`
	KeyHash            string `db:"key_hash" json:"key_hash"`
	KeyPreview         string `db:"key_preview" json:"key_preview"`
	EncryptedKey       string `db:"encrypted_key" json:"encrypted_key"`
	RateLimitPerMinute int64  `db:"rate_limit_per_minute" json:"rate_limit_per_minute"`
	DailyQuotaCents    int64  `db:"daily_quota_cents" json:"daily_quota_cents"`
	MonthlyQuotaCents  int64  `db:"monthly_quota_cents" json:"monthly_quota_cents"`
	TotalQuotaCents    int64  `db:"total_quota_cents" json:"total_quota_cents"`
	AllowedModels      string `db:"allowed_models" json:"allowed_models"`
	MaxTokensLimit     int64  `db:"max_tokens_limit" json:"max_tokens_limit"`
	IsActive           int64  `db:"is_active" json:"is_active"`
	CreatedAt          string `db:"created_at" json:"created_at"`
	LastUsedAt         string `db:"last_used_at" json:"last_used_at"`
	DeletedAt          string `db:"deleted_at" json:"deleted_at"`
}

type ModelConfig struct {
	ID                                            int64  `db:"id" json:"id"`
	PublicName                                    string `db:"public_name" json:"public_name"`
	UpstreamName                                  string `db:"upstream_name" json:"upstream_name"`
	Provider                                      string `db:"provider" json:"provider"`
	CacheHitInputPriceMicroCentsPerMillion        int64  `db:"cache_hit_input_price_micro_cents_per_million" json:"cache_hit_input_price_micro_cents_per_million"`
	InputPriceMicroCentsPerMillion                int64  `db:"input_price_micro_cents_per_million" json:"input_price_micro_cents_per_million"`
	OutputPriceMicroCentsPerMillion               int64  `db:"output_price_micro_cents_per_million" json:"output_price_micro_cents_per_million"`
	UpstreamCacheHitInputCostMicroCentsPerMillion int64  `db:"upstream_cache_hit_input_cost_micro_cents_per_million" json:"upstream_cache_hit_input_cost_micro_cents_per_million"`
	UpstreamInputCostMicroCentsPerMillion         int64  `db:"upstream_input_cost_micro_cents_per_million" json:"upstream_input_cost_micro_cents_per_million"`
	UpstreamOutputCostMicroCentsPerMillion        int64  `db:"upstream_output_cost_micro_cents_per_million" json:"upstream_output_cost_micro_cents_per_million"`
	IsActive                                      int64  `db:"is_active" json:"is_active"`
	CreatedAt                                     string `db:"created_at" json:"created_at"`
	UpdatedAt                                     string `db:"updated_at" json:"updated_at"`
	DeletedAt                                     string `db:"deleted_at" json:"deleted_at"`
}

type UpstreamChannel struct {
	ID                  int64  `db:"id" json:"id"`
	Name                string `db:"name" json:"name"`
	Provider            string `db:"provider" json:"provider"`
	Protocol            string `db:"protocol" json:"protocol"`
	BaseURL             string `db:"base_url" json:"base_url"`
	EncryptedAPIKey     string `db:"encrypted_api_key" json:"encrypted_api_key"`
	APIKeyPreview       string `db:"api_key_preview" json:"api_key_preview"`
	Models              string `db:"models" json:"models"`
	Priority            int64  `db:"priority" json:"priority"`
	IsActive            int64  `db:"is_active" json:"is_active"`
	LastTestAt          string `db:"last_test_at" json:"last_test_at"`
	LastTestStatus      string `db:"last_test_status" json:"last_test_status"`
	LastTestMessage     string `db:"last_test_message" json:"last_test_message"`
	ConsecutiveFailures int64  `db:"consecutive_failures" json:"consecutive_failures"`
	CooldownUntil       string `db:"cooldown_until" json:"cooldown_until"`
	InFlight            int64  `db:"in_flight" json:"in_flight"`
	TotalRequests       int64  `db:"total_requests" json:"total_requests"`
	TotalFailures       int64  `db:"total_failures" json:"total_failures"`
	TotalTimeouts       int64  `db:"total_timeouts" json:"total_timeouts"`
	AvgLatencyMs        int64  `db:"avg_latency_ms" json:"avg_latency_ms"`
	LastLatencyMs       *int64 `db:"last_latency_ms" json:"last_latency_ms"`
	CreatedAt           string `db:"created_at" json:"created_at"`
	UpdatedAt           string `db:"updated_at" json:"updated_at"`
	DeletedAt           string `db:"deleted_at" json:"deleted_at"`
}

type Announcement struct {
	ID        int64  `db:"id" json:"id"`
	Title     string `db:"title" json:"title"`
	Content   string `db:"content" json:"content"`
	IsActive  int64  `db:"is_active" json:"is_active"`
	CreatedAt string `db:"created_at" json:"created_at"`
	UpdatedAt string `db:"updated_at" json:"updated_at"`
}

type ClientFeedback struct {
	ID           int64  `db:"id" json:"id"`
	CustomerID   int64  `db:"customer_id" json:"customer_id"`
	CustomerName string `db:"customer_name" json:"customer_name"`
	Type         string `db:"type" json:"type"`
	Subject      string `db:"subject" json:"subject"`
	Content      string `db:"content" json:"content"`
	Status       string `db:"status" json:"status"`
	CreatedAt    string `db:"created_at" json:"created_at"`
	UpdatedAt    string `db:"updated_at" json:"updated_at"`
}

type RechargeRequest struct {
	ID           int64  `db:"id" json:"id"`
	CustomerID   int64  `db:"customer_id" json:"customer_id"`
	CustomerName string `db:"customer_name" json:"customer_name"`
	AmountCents  int64  `db:"amount_cents" json:"amount_cents"`
	Note         string `db:"note" json:"note"`
	Status       string `db:"status" json:"status"`
	AdminNote    string `db:"admin_note" json:"admin_note"`
	ReviewedBy   string `db:"reviewed_by" json:"reviewed_by"`
	ReviewedAt   string `db:"reviewed_at" json:"reviewed_at"`
	CreatedAt    string `db:"created_at" json:"created_at"`
	UpdatedAt    string `db:"updated_at" json:"updated_at"`
}

type PaymentSettings struct {
	ID               int64  `db:"id" json:"id"`
	Method           string `db:"method" json:"method"`
	PayeeName        string `db:"payee_name" json:"payee_name"`
	AccountInfo      string `db:"account_info" json:"account_info"`
	QRImageURL       string `db:"qr_image_url" json:"qr_image_url"`
	Instructions     string `db:"instructions" json:"instructions"`
	MinRechargeCents int64  `db:"min_recharge_cents" json:"min_recharge_cents"`
	IsActive         int64  `db:"is_active" json:"is_active"`
	UpdatedAt        string `db:"updated_at" json:"updated_at"`
}

type ChannelMonitorSettings struct {
	ID              int64  `db:"id" json:"id"`
	Enabled         int64  `db:"enabled" json:"enabled"`
	IntervalMinutes int64  `db:"interval_minutes" json:"interval_minutes"`
	LastRunAt       string `db:"last_run_at" json:"last_run_at"`
	LastTotal       int64  `db:"last_total" json:"last_total"`
	LastSucceeded   int64  `db:"last_succeeded" json:"last_succeeded"`
	LastFailed      int64  `db:"last_failed" json:"last_failed"`
	UpdatedAt       string `db:"updated_at" json:"updated_at"`
}

type Reservation struct {
	ID                        int64   `db:"id" json:"id"`
	CustomerID                int64   `db:"customer_id" json:"customer_id"`
	APIKeyID                  int64   `db:"api_key_id" json:"api_key_id"`
	ModelID                   int64   `db:"model_id" json:"model_id"`
	Status                    string  `db:"status" json:"status"`
	EstimatedPromptTokens     int64   `db:"estimated_prompt_tokens" json:"estimated_prompt_tokens"`
	EstimatedCompletionTokens int64   `db:"estimated_completion_tokens" json:"estimated_completion_tokens"`
	ReservedCents             int64   `db:"reserved_cents" json:"reserved_cents"`
	ActualPromptTokens        *int64  `db:"actual_prompt_tokens" json:"actual_prompt_tokens"`
	ActualCompletionTokens    *int64  `db:"actual_completion_tokens" json:"actual_completion_tokens"`
	ActualCents               *int64  `db:"actual_cents" json:"actual_cents"`
	CreatedAt                 string  `db:"created_at" json:"created_at"`
	SettledAt                 *string `db:"settled_at" json:"settled_at"`
}

type AuthContext struct {
	Customer Customer
	APIKey   APIKey
}

type ChatUsage struct {
	PromptTokens          int64 `json:"prompt_tokens,omitempty"`
	PromptCacheHitTokens  int64 `json:"prompt_cache_hit_tokens,omitempty"`
	PromptCacheMissTokens int64 `json:"prompt_cache_miss_tokens,omitempty"`
	CompletionTokens      int64 `json:"completion_tokens,omitempty"`
	TotalTokens           int64 `json:"total_tokens,omitempty"`
}
