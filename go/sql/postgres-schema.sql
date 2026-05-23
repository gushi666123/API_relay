CREATE TABLE IF NOT EXISTS admins (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_groups (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  price_multiplier_bps INTEGER NOT NULL DEFAULT 10000,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  group_id BIGINT NOT NULL DEFAULT 1 REFERENCES customer_groups(id),
  login_username TEXT UNIQUE,
  login_password_hash TEXT,
  login_frozen INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  balance_cents BIGINT NOT NULL DEFAULT 0,
  frozen_cents BIGINT NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email_verification_token TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email_verification_expires_at TEXT;

CREATE TABLE IF NOT EXISTS api_keys (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_preview TEXT NOT NULL,
  encrypted_key TEXT,
  rate_limit_per_minute INTEGER NOT NULL DEFAULT 60,
  daily_quota_cents BIGINT NOT NULL DEFAULT 0,
  monthly_quota_cents BIGINT NOT NULL DEFAULT 0,
  total_quota_cents BIGINT NOT NULL DEFAULT 0,
  allowed_models TEXT,
  max_tokens_limit INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS model_configs (
  id BIGSERIAL PRIMARY KEY,
  public_name TEXT NOT NULL UNIQUE,
  upstream_name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'deepseek',
  cache_hit_input_price_micro_cents_per_million BIGINT NOT NULL DEFAULT 0,
  input_price_micro_cents_per_million BIGINT NOT NULL,
  output_price_micro_cents_per_million BIGINT NOT NULL,
  upstream_cache_hit_input_cost_micro_cents_per_million BIGINT NOT NULL DEFAULT 0,
  upstream_input_cost_micro_cents_per_million BIGINT NOT NULL DEFAULT 0,
  upstream_output_cost_micro_cents_per_million BIGINT NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS upstream_channels (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'deepseek',
  protocol TEXT NOT NULL DEFAULT 'openai-compatible',
  base_url TEXT NOT NULL,
  encrypted_api_key TEXT,
  api_key_preview TEXT,
  models TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_test_at TEXT,
  last_test_status TEXT,
  last_test_message TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  cooldown_until TEXT,
  in_flight INTEGER NOT NULL DEFAULT 0,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_failures INTEGER NOT NULL DEFAULT 0,
  total_timeouts INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms INTEGER NOT NULL DEFAULT 0,
  last_latency_ms INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS reservations (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  api_key_id BIGINT NOT NULL REFERENCES api_keys(id),
  model_id BIGINT NOT NULL REFERENCES model_configs(id),
  status TEXT NOT NULL,
  estimated_prompt_tokens BIGINT NOT NULL,
  estimated_completion_tokens BIGINT NOT NULL,
  reserved_cents BIGINT NOT NULL,
  actual_prompt_tokens BIGINT,
  actual_completion_tokens BIGINT,
  actual_cents BIGINT,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS balance_ledger (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  balance_after_cents BIGINT NOT NULL,
  reservation_id BIGINT REFERENCES reservations(id),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS call_logs (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  api_key_id BIGINT NOT NULL REFERENCES api_keys(id),
  model_id BIGINT NOT NULL REFERENCES model_configs(id),
  reservation_id BIGINT REFERENCES reservations(id),
  request_id TEXT,
  stream INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  http_status INTEGER,
  upstream_channel_id BIGINT,
  upstream_channel_name TEXT,
  prompt_tokens BIGINT,
  prompt_cache_hit_tokens BIGINT,
  prompt_cache_miss_tokens BIGINT,
  completion_tokens BIGINT,
  total_tokens BIGINT,
  cost_cents BIGINT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_operation_logs (
  id BIGSERIAL PRIMARY KEY,
  admin_id BIGINT REFERENCES admins(id),
  admin_username TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id BIGINT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS announcements (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS client_feedback (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recharge_requests (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  amount_cents BIGINT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  method TEXT NOT NULL DEFAULT 'manual',
  payee_name TEXT,
  account_info TEXT,
  qr_image_url TEXT,
  instructions TEXT,
  min_recharge_cents BIGINT NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_monitor_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  interval_minutes INTEGER NOT NULL DEFAULT 5,
  last_run_at TEXT,
  last_total INTEGER NOT NULL DEFAULT 0,
  last_succeeded INTEGER NOT NULL DEFAULT 0,
  last_failed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT INTO customer_groups (id, name, price_multiplier_bps, is_default, created_at, updated_at)
VALUES (1, '默认分组', 10000, 1, NOW()::TEXT, NOW()::TEXT)
ON CONFLICT (id) DO NOTHING;

INSERT INTO model_configs (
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
  updated_at
)
VALUES (
  'deepseek-v4-pro',
  'deepseek-v4-pro',
  'deepseek',
  2000000,
  2000000,
  8000000,
  0,
  0,
  0,
  1,
  NOW()::TEXT,
  NOW()::TEXT
)
ON CONFLICT (public_name) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_reservations_stuck
  ON reservations(status, created_at);
CREATE INDEX IF NOT EXISTS idx_api_keys_customer
  ON api_keys(customer_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_call_logs_customer_created
  ON call_logs(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upstream_channels_active
  ON upstream_channels(provider, protocol, priority ASC, total_requests ASC, total_failures ASC, id)
  WHERE is_active = 1 AND deleted_at IS NULL;
