export type Admin = {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
};

export type AdminOperationLog = {
  id: number;
  admin_id: number | null;
  admin_username: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  details: string | null;
  ip: string | null;
  created_at: string;
};

export type Customer = {
  id: number;
  name: string;
  group_id: number;
  group_name?: string;
  price_multiplier_bps?: number;
  login_username: string | null;
  login_password_hash: string | null;
  login_frozen: number;
  last_login_at: string | null;
  balance_cents: number;
  frozen_cents: number;
  is_active: number;
  created_at: string;
};

export type CustomerGroup = {
  id: number;
  name: string;
  price_multiplier_bps: number;
  is_default: number;
  created_at: string;
  updated_at: string;
};

export type ApiKeyRecord = {
  id: number;
  customer_id: number;
  name: string;
  key_hash: string;
  key_preview: string;
  encrypted_key: string | null;
  rate_limit_per_minute: number;
  daily_quota_cents: number;
  monthly_quota_cents: number;
  total_quota_cents: number;
  allowed_models: string | null;
  max_tokens_limit: number;
  is_active: number;
  created_at: string;
  last_used_at: string | null;
  deleted_at: string | null;
};

export type ModelConfig = {
  id: number;
  public_name: string;
  upstream_name: string;
  provider: string;
  cache_hit_input_price_micro_cents_per_million: number;
  input_price_micro_cents_per_million: number;
  output_price_micro_cents_per_million: number;
  upstream_cache_hit_input_cost_micro_cents_per_million: number;
  upstream_input_cost_micro_cents_per_million: number;
  upstream_output_cost_micro_cents_per_million: number;
  is_active: number;
  created_at: string;
  updated_at: string;
};

export type UpstreamChannel = {
  id: number;
  name: string;
  provider: string;
  protocol: string;
  base_url: string;
  encrypted_api_key: string | null;
  api_key_preview: string | null;
  models: string | null;
  priority: number;
  is_active: number;
  last_test_at: string | null;
  last_test_status: string | null;
  last_test_message: string | null;
  consecutive_failures: number;
  cooldown_until: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type Announcement = {
  id: number;
  title: string;
  content: string;
  is_active: number;
  created_at: string;
  updated_at: string;
};

export type ClientFeedback = {
  id: number;
  customer_id: number;
  customer_name?: string;
  type: string;
  subject: string;
  content: string;
  status: string;
  created_at: string;
  updated_at: string;
};

export type RechargeRequest = {
  id: number;
  customer_id: number;
  customer_name?: string;
  amount_cents: number;
  note: string | null;
  status: string;
  admin_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PaymentSettings = {
  id: number;
  method: string;
  payee_name: string | null;
  account_info: string | null;
  qr_image_url: string | null;
  instructions: string | null;
  min_recharge_cents: number;
  is_active: number;
  updated_at: string;
};

export type ChannelMonitorSettings = {
  id: number;
  enabled: number;
  interval_minutes: number;
  last_run_at: string | null;
  last_total: number;
  last_succeeded: number;
  last_failed: number;
  updated_at: string;
};

export type Reservation = {
  id: number;
  customer_id: number;
  api_key_id: number;
  model_id: number;
  status: "reserved" | "settled" | "released";
  estimated_prompt_tokens: number;
  estimated_completion_tokens: number;
  reserved_cents: number;
  actual_prompt_tokens: number | null;
  actual_completion_tokens: number | null;
  actual_cents: number | null;
  created_at: string;
  settled_at: string | null;
};

export type AuthContext = {
  customer: Customer;
  apiKey: ApiKeyRecord;
};

export type ChatUsage = {
  prompt_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};
