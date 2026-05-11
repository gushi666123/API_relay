import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import type {
  Admin,
  AdminOperationLog,
  Announcement,
  ApiKeyRecord,
  AuthContext,
  ChannelMonitorSettings,
  ClientFeedback,
  Customer,
  CustomerGroup,
  ModelConfig,
  PaymentSettings,
  RechargeRequest,
  Reservation,
  UpstreamChannel,
} from "./types.js";
import {
  centsToYuan,
  costMicroCents,
  costMicroCentsDetailed,
  createApiKey,
  decryptText,
  encryptText,
  hashApiKey,
  hashPassword,
  microCentsToBillableCents,
  nowIso,
  priceYuanToMicroCents,
  verifyPassword,
  yuanToCents,
} from "./utils.js";

type SqlValue = string | number | null;

const dbPath = resolve(process.cwd(), config.databasePath);
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

export function getDatabasePath() {
  return dbPath;
}

export function checkpointDatabase() {
  db.exec("PRAGMA wal_checkpoint(FULL);");
}

export function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      group_id INTEGER NOT NULL DEFAULT 1 REFERENCES customer_groups(id),
      login_username TEXT UNIQUE,
      login_password_hash TEXT,
      login_frozen INTEGER NOT NULL DEFAULT 0,
      last_login_at TEXT,
      balance_cents INTEGER NOT NULL DEFAULT 0,
      frozen_cents INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      price_multiplier_bps INTEGER NOT NULL DEFAULT 10000,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_preview TEXT NOT NULL,
      encrypted_key TEXT,
      rate_limit_per_minute INTEGER NOT NULL DEFAULT 60,
      daily_quota_cents INTEGER NOT NULL DEFAULT 0,
      monthly_quota_cents INTEGER NOT NULL DEFAULT 0,
      total_quota_cents INTEGER NOT NULL DEFAULT 0,
      allowed_models TEXT,
      max_tokens_limit INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS model_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      public_name TEXT NOT NULL UNIQUE,
      upstream_name TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'deepseek',
      cache_hit_input_price_micro_cents_per_million INTEGER NOT NULL DEFAULT 0,
      input_price_micro_cents_per_million INTEGER NOT NULL,
      output_price_micro_cents_per_million INTEGER NOT NULL,
      upstream_cache_hit_input_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0,
      upstream_input_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0,
      upstream_output_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS upstream_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      api_key_id INTEGER NOT NULL REFERENCES api_keys(id),
      model_id INTEGER NOT NULL REFERENCES model_configs(id),
      status TEXT NOT NULL,
      estimated_prompt_tokens INTEGER NOT NULL,
      estimated_completion_tokens INTEGER NOT NULL,
      reserved_cents INTEGER NOT NULL,
      actual_prompt_tokens INTEGER,
      actual_completion_tokens INTEGER,
      actual_cents INTEGER,
      created_at TEXT NOT NULL,
      settled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS balance_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      type TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      balance_after_cents INTEGER NOT NULL,
      reservation_id INTEGER REFERENCES reservations(id),
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      api_key_id INTEGER NOT NULL REFERENCES api_keys(id),
      model_id INTEGER NOT NULL REFERENCES model_configs(id),
      reservation_id INTEGER REFERENCES reservations(id),
      request_id TEXT,
      stream INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      http_status INTEGER,
      upstream_channel_id INTEGER,
      upstream_channel_name TEXT,
      prompt_tokens INTEGER,
      prompt_cache_hit_tokens INTEGER,
      prompt_cache_miss_tokens INTEGER,
      completion_tokens INTEGER,
      total_tokens INTEGER,
      cost_cents INTEGER,
      error_message TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS admin_operation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER REFERENCES admins(id),
      admin_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id INTEGER,
      details TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS client_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      type TEXT NOT NULL,
      subject TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recharge_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      amount_cents INTEGER NOT NULL,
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
      min_recharge_cents INTEGER NOT NULL DEFAULT 0,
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
  `);

  const apiKeyColumns = db.prepare("PRAGMA table_info(api_keys)").all() as Array<{
    name: string;
  }>;
  if (!apiKeyColumns.some((column) => column.name === "encrypted_key")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN encrypted_key TEXT;");
  }
  if (!apiKeyColumns.some((column) => column.name === "deleted_at")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN deleted_at TEXT;");
  }
  if (!apiKeyColumns.some((column) => column.name === "rate_limit_per_minute")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN rate_limit_per_minute INTEGER NOT NULL DEFAULT 60;");
  }
  if (!apiKeyColumns.some((column) => column.name === "daily_quota_cents")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN daily_quota_cents INTEGER NOT NULL DEFAULT 0;");
  }
  if (!apiKeyColumns.some((column) => column.name === "monthly_quota_cents")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN monthly_quota_cents INTEGER NOT NULL DEFAULT 0;");
  }
  if (!apiKeyColumns.some((column) => column.name === "total_quota_cents")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN total_quota_cents INTEGER NOT NULL DEFAULT 0;");
  }
  if (!apiKeyColumns.some((column) => column.name === "allowed_models")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN allowed_models TEXT;");
  }
  if (!apiKeyColumns.some((column) => column.name === "max_tokens_limit")) {
    db.exec("ALTER TABLE api_keys ADD COLUMN max_tokens_limit INTEGER NOT NULL DEFAULT 0;");
  }

  const customerColumns = db.prepare("PRAGMA table_info(customers)").all() as Array<{
    name: string;
  }>;
  const now = nowIso();
  db.prepare(
    `INSERT OR IGNORE INTO customer_groups (
      id,
      name,
      price_multiplier_bps,
      is_default,
      created_at,
      updated_at
    ) VALUES (1, '默认分组', 10000, 1, ?, ?)`,
  ).run(now, now);
  if (!customerColumns.some((column) => column.name === "group_id")) {
    db.exec("ALTER TABLE customers ADD COLUMN group_id INTEGER NOT NULL DEFAULT 1;");
  }
  if (!customerColumns.some((column) => column.name === "login_username")) {
    db.exec("ALTER TABLE customers ADD COLUMN login_username TEXT;");
  }
  if (!customerColumns.some((column) => column.name === "login_password_hash")) {
    db.exec("ALTER TABLE customers ADD COLUMN login_password_hash TEXT;");
  }
  if (!customerColumns.some((column) => column.name === "login_frozen")) {
    db.exec("ALTER TABLE customers ADD COLUMN login_frozen INTEGER NOT NULL DEFAULT 0;");
  }
  if (!customerColumns.some((column) => column.name === "last_login_at")) {
    db.exec("ALTER TABLE customers ADD COLUMN last_login_at TEXT;");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_login_username ON customers(login_username) WHERE login_username IS NOT NULL;");

  const modelColumns = db.prepare("PRAGMA table_info(model_configs)").all() as Array<{
    name: string;
  }>;
  if (!modelColumns.some((column) => column.name === "cache_hit_input_price_micro_cents_per_million")) {
    db.exec("ALTER TABLE model_configs ADD COLUMN cache_hit_input_price_micro_cents_per_million INTEGER NOT NULL DEFAULT 0;");
    db.exec("UPDATE model_configs SET cache_hit_input_price_micro_cents_per_million = input_price_micro_cents_per_million;");
  }
  if (!modelColumns.some((column) => column.name === "upstream_input_cost_micro_cents_per_million")) {
    db.exec("ALTER TABLE model_configs ADD COLUMN upstream_input_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0;");
  }
  if (!modelColumns.some((column) => column.name === "upstream_cache_hit_input_cost_micro_cents_per_million")) {
    db.exec("ALTER TABLE model_configs ADD COLUMN upstream_cache_hit_input_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0;");
    db.exec("UPDATE model_configs SET upstream_cache_hit_input_cost_micro_cents_per_million = upstream_input_cost_micro_cents_per_million;");
  }
  if (!modelColumns.some((column) => column.name === "upstream_output_cost_micro_cents_per_million")) {
    db.exec("ALTER TABLE model_configs ADD COLUMN upstream_output_cost_micro_cents_per_million INTEGER NOT NULL DEFAULT 0;");
  }
  if (!modelColumns.some((column) => column.name === "deleted_at")) {
    db.exec("ALTER TABLE model_configs ADD COLUMN deleted_at TEXT;");
  }

  const channelColumns = db.prepare("PRAGMA table_info(upstream_channels)").all() as Array<{
    name: string;
  }>;
  if (!channelColumns.some((column) => column.name === "deleted_at")) {
    db.exec("ALTER TABLE upstream_channels ADD COLUMN deleted_at TEXT;");
  }
  if (!channelColumns.some((column) => column.name === "protocol")) {
    db.exec("ALTER TABLE upstream_channels ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai-compatible';");
  }
  if (!channelColumns.some((column) => column.name === "consecutive_failures")) {
    db.exec("ALTER TABLE upstream_channels ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;");
  }
  if (!channelColumns.some((column) => column.name === "cooldown_until")) {
    db.exec("ALTER TABLE upstream_channels ADD COLUMN cooldown_until TEXT;");
  }

  const callLogColumns = db.prepare("PRAGMA table_info(call_logs)").all() as Array<{
    name: string;
  }>;
  if (!callLogColumns.some((column) => column.name === "prompt_cache_hit_tokens")) {
    db.exec("ALTER TABLE call_logs ADD COLUMN prompt_cache_hit_tokens INTEGER;");
  }
  if (!callLogColumns.some((column) => column.name === "prompt_cache_miss_tokens")) {
    db.exec("ALTER TABLE call_logs ADD COLUMN prompt_cache_miss_tokens INTEGER;");
    db.exec("UPDATE call_logs SET prompt_cache_miss_tokens = prompt_tokens WHERE prompt_cache_miss_tokens IS NULL;");
  }
  if (!callLogColumns.some((column) => column.name === "upstream_channel_id")) {
    db.exec("ALTER TABLE call_logs ADD COLUMN upstream_channel_id INTEGER;");
  }
  if (!callLogColumns.some((column) => column.name === "upstream_channel_name")) {
    db.exec("ALTER TABLE call_logs ADD COLUMN upstream_channel_name TEXT;");
  }

  const existing = db
    .prepare("SELECT id FROM model_configs WHERE public_name = ?")
    .get("deepseek-v4-pro");
  if (!existing) {
    const now = nowIso();
    db.prepare(
      `INSERT INTO model_configs (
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
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 1, ?, ?)`,
    ).run(
      "deepseek-v4-pro",
      "deepseek-v4-pro",
      "deepseek",
      priceYuanToMicroCents("2"),
      priceYuanToMicroCents("2"),
      priceYuanToMicroCents("8"),
      now,
      now,
    );
  }
}

export function getAdminByUsername(username: string) {
  return db.prepare("SELECT * FROM admins WHERE username = ?").get(username) as
    | Admin
    | undefined;
}

export function getAdminById(id: number) {
  return db.prepare("SELECT * FROM admins WHERE id = ?").get(id) as Admin | undefined;
}

export function verifyAdmin(username: string, password: string) {
  const admin = getAdminByUsername(username);
  if (!admin || !verifyPassword(password, admin.password_hash)) return null;
  return admin;
}

export function createAdmin(username: string, password: string) {
  const now = nowIso();
  db.prepare(
    "INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)",
  ).run(username, hashPassword(password), now);
}

export function resetAdmin(id: number, username: string, password: string) {
  db.prepare("UPDATE admins SET username = ?, password_hash = ? WHERE id = ?").run(
    username,
    hashPassword(password),
    id,
  );
}

export function updateAdminProfile(input: {
  id: number;
  username: string;
  currentPassword: string;
  newPassword?: string;
}) {
  const admin = getAdminById(input.id);
  if (!admin) throw new Error("管理员不存在");
  if (!verifyPassword(input.currentPassword, admin.password_hash)) {
    throw new Error("当前密码错误");
  }

  const nextUsername = input.username.trim();
  if (!nextUsername) throw new Error("管理员账号不能为空");
  const nextPasswordHash = input.newPassword
    ? hashPassword(input.newPassword)
    : admin.password_hash;

  db.prepare("UPDATE admins SET username = ?, password_hash = ? WHERE id = ?").run(
    nextUsername,
    nextPasswordHash,
    input.id,
  );
}

export function listAdmins() {
  return db.prepare("SELECT id, username, created_at FROM admins ORDER BY id").all() as Array<{
    id: number;
    username: string;
    created_at: string;
  }>;
}

export function hasAdmins() {
  const row = db.prepare("SELECT COUNT(*) AS count FROM admins").get() as {
    count: number;
  };
  return row.count > 0;
}

export function createAdminOperationLog(input: {
  adminId?: number;
  adminUsername?: string;
  action: string;
  targetType?: string;
  targetId?: number;
  details?: string;
  ip?: string;
}) {
  db.prepare(
    `INSERT INTO admin_operation_logs (
      admin_id,
      admin_username,
      action,
      target_type,
      target_id,
      details,
      ip,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.adminId ?? null,
    input.adminUsername || "unknown",
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    input.details ?? null,
    input.ip ?? null,
    nowIso(),
  );
}

export function listAdminOperationLogs(limit = 100) {
  return db
    .prepare("SELECT * FROM admin_operation_logs ORDER BY id DESC LIMIT ?")
    .all(limit) as AdminOperationLog[];
}

export function listAnnouncements(includeInactive = false) {
  const sql = includeInactive
    ? "SELECT * FROM announcements ORDER BY id DESC"
    : "SELECT * FROM announcements WHERE is_active = 1 ORDER BY id DESC";
  return db.prepare(sql).all() as Announcement[];
}

export function createAnnouncement(input: {
  title: string;
  content: string;
  isActive: boolean;
}) {
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title) throw new Error("公告标题不能为空");
  if (!content) throw new Error("公告内容不能为空");
  const now = nowIso();
  const result = db
    .prepare(
      "INSERT INTO announcements (title, content, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(title, content, input.isActive ? 1 : 0, now, now);
  return db
    .prepare("SELECT * FROM announcements WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as Announcement;
}

export function setAnnouncementActive(id: number, active: boolean) {
  db.prepare("UPDATE announcements SET is_active = ?, updated_at = ? WHERE id = ?").run(
    active ? 1 : 0,
    nowIso(),
    id,
  );
}

export function deleteAnnouncement(id: number) {
  const result = db.prepare("DELETE FROM announcements WHERE id = ?").run(id);
  if (!result.changes) throw new Error("公告不存在");
}

export function listClientFeedback(limit = 100) {
  return db
    .prepare(
      `SELECT client_feedback.*, customers.name AS customer_name
       FROM client_feedback
       JOIN customers ON customers.id = client_feedback.customer_id
       ORDER BY client_feedback.id DESC
       LIMIT ?`,
    )
    .all(limit) as ClientFeedback[];
}

export function listClientFeedbackByCustomer(customerId: number, limit = 20) {
  return db
    .prepare(
      `SELECT client_feedback.*, customers.name AS customer_name
       FROM client_feedback
       JOIN customers ON customers.id = client_feedback.customer_id
       WHERE client_feedback.customer_id = ?
       ORDER BY client_feedback.id DESC
       LIMIT ?`,
    )
    .all(customerId, limit) as ClientFeedback[];
}

export function createClientFeedback(input: {
  customerId: number;
  type: string;
  subject: string;
  content: string;
}) {
  const customer = getCustomer(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const type = input.type.trim() || "general";
  const subject = input.subject.trim();
  const content = input.content.trim();
  if (!subject) throw new Error("反馈标题不能为空");
  if (!content) throw new Error("反馈内容不能为空");
  if (subject.length > 120) throw new Error("反馈标题最多 120 个字");
  if (content.length > 2000) throw new Error("反馈内容最多 2000 个字");
  const now = nowIso();
  const result = db
    .prepare(
      "INSERT INTO client_feedback (customer_id, type, subject, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?)",
    )
    .run(input.customerId, type.slice(0, 40), subject, content, now, now);
  return db
    .prepare("SELECT * FROM client_feedback WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as ClientFeedback;
}

export function setClientFeedbackStatus(id: number, status: string) {
  const nextStatus = status.trim() || "open";
  if (!["open", "completed", "closed"].includes(nextStatus)) {
    throw new Error("反馈状态不正确");
  }
  db.prepare("UPDATE client_feedback SET status = ?, updated_at = ? WHERE id = ?").run(
    nextStatus,
    nowIso(),
    id,
  );
}

export function deleteClientFeedbackByCustomer(id: number, customerId: number) {
  const result = db
    .prepare("DELETE FROM client_feedback WHERE id = ? AND customer_id = ?")
    .run(id, customerId);
  if (!result.changes) throw new Error("反馈不存在或无权删除");
}

export function getPaymentSettings() {
  const existing = db.prepare("SELECT * FROM payment_settings WHERE id = 1").get() as
    | PaymentSettings
    | undefined;
  if (existing) return existing;
  const now = nowIso();
  db.prepare(
    `INSERT INTO payment_settings (
      id,
      method,
      payee_name,
      account_info,
      qr_image_url,
      instructions,
      min_recharge_cents,
      is_active,
      updated_at
    ) VALUES (1, 'manual', '', '', '', '请先按管理员提供的方式付款，再提交充值申请。管理员核对后会为你入账。', 0, 1, ?)`,
  ).run(now);
  return db.prepare("SELECT * FROM payment_settings WHERE id = 1").get() as PaymentSettings;
}

export function updatePaymentSettings(input: {
  method: string;
  payeeName?: string;
  accountInfo?: string;
  qrImageUrl?: string;
  instructions?: string;
  minRechargeYuan?: string | number;
  isActive?: boolean;
}) {
  const method = input.method.trim() || "manual";
  const payeeName = String(input.payeeName || "").trim();
  const accountInfo = String(input.accountInfo || "").trim();
  const qrImageUrl = String(input.qrImageUrl || "").trim();
  const instructions = String(input.instructions || "").trim();
  const minRechargeCents = yuanToCents(input.minRechargeYuan ?? "0");
  if (method.length > 40) throw new Error("收款方式最多 40 个字");
  if (payeeName.length > 120) throw new Error("收款人最多 120 个字");
  if (accountInfo.length > 1000) throw new Error("收款账号说明最多 1000 个字");
  if (qrImageUrl.length > 1000) throw new Error("二维码图片地址最多 1000 个字");
  if (instructions.length > 2000) throw new Error("充值说明最多 2000 个字");
  const now = nowIso();
  db.prepare(
    `INSERT INTO payment_settings (
      id,
      method,
      payee_name,
      account_info,
      qr_image_url,
      instructions,
      min_recharge_cents,
      is_active,
      updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      method = excluded.method,
      payee_name = excluded.payee_name,
      account_info = excluded.account_info,
      qr_image_url = excluded.qr_image_url,
      instructions = excluded.instructions,
      min_recharge_cents = excluded.min_recharge_cents,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at`,
  ).run(
    method,
    payeeName,
    accountInfo,
    qrImageUrl,
    instructions,
    minRechargeCents,
    input.isActive === false ? 0 : 1,
    now,
  );
  return getPaymentSettings();
}

export function getChannelMonitorSettings() {
  const existing = db.prepare("SELECT * FROM channel_monitor_settings WHERE id = 1").get() as
    | ChannelMonitorSettings
    | undefined;
  if (existing) return existing;
  const now = nowIso();
  db.prepare(
    `INSERT INTO channel_monitor_settings (
      id,
      enabled,
      interval_minutes,
      last_run_at,
      last_total,
      last_succeeded,
      last_failed,
      updated_at
    ) VALUES (1, 0, 5, NULL, 0, 0, 0, ?)`,
  ).run(now);
  return db.prepare("SELECT * FROM channel_monitor_settings WHERE id = 1").get() as
    ChannelMonitorSettings;
}

export function updateChannelMonitorSettings(input: {
  enabled: boolean;
  intervalMinutes: number;
}) {
  const intervalMinutes = Number(input.intervalMinutes || 5);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
    throw new Error("自动检测间隔必须是 1 到 1440 分钟之间的整数");
  }
  const current = getChannelMonitorSettings();
  const now = nowIso();
  db.prepare(
    `UPDATE channel_monitor_settings
     SET enabled = ?,
         interval_minutes = ?,
         updated_at = ?
     WHERE id = 1`,
  ).run(input.enabled ? 1 : 0, intervalMinutes, now);
  return {
    ...current,
    enabled: input.enabled ? 1 : 0,
    interval_minutes: intervalMinutes,
    updated_at: now,
  } as ChannelMonitorSettings;
}

export function recordChannelMonitorRun(input: {
  total: number;
  succeeded: number;
  failed: number;
}) {
  const now = nowIso();
  getChannelMonitorSettings();
  db.prepare(
    `UPDATE channel_monitor_settings
     SET last_run_at = ?,
         last_total = ?,
         last_succeeded = ?,
         last_failed = ?,
         updated_at = ?
     WHERE id = 1`,
  ).run(now, input.total, input.succeeded, input.failed, now);
}

export function listRechargeRequests(limit = 100) {
  return db
    .prepare(
      `SELECT recharge_requests.*, customers.name AS customer_name
       FROM recharge_requests
       JOIN customers ON customers.id = recharge_requests.customer_id
       ORDER BY recharge_requests.id DESC
       LIMIT ?`,
    )
    .all(limit) as RechargeRequest[];
}

export function listRechargeRequestsByCustomer(customerId: number, limit = 50) {
  return db
    .prepare(
      `SELECT recharge_requests.*, customers.name AS customer_name
       FROM recharge_requests
       JOIN customers ON customers.id = recharge_requests.customer_id
       WHERE recharge_requests.customer_id = ?
       ORDER BY recharge_requests.id DESC
       LIMIT ?`,
    )
    .all(customerId, limit) as RechargeRequest[];
}

export function createRechargeRequest(input: {
  customerId: number;
  amount: string | number;
  note?: string;
}) {
  const customer = getCustomer(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const amountCents = yuanToCents(input.amount);
  if (amountCents <= 0) throw new Error("充值申请金额必须大于 0");
  if (amountCents > 10_000_000) throw new Error("单次充值申请不能超过 100000 元");
  const paymentSettings = getPaymentSettings();
  if (paymentSettings.min_recharge_cents > 0 && amountCents < paymentSettings.min_recharge_cents) {
    throw new Error(`最低充值金额为 ¥${centsToYuan(paymentSettings.min_recharge_cents)}`);
  }
  const note = String(input.note || "").trim();
  if (note.length > 500) throw new Error("充值备注最多 500 个字");
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO recharge_requests (
        customer_id,
        amount_cents,
        note,
        status,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, 'pending', ?, ?)`,
    )
    .run(input.customerId, amountCents, note || null, now, now);
  return db
    .prepare("SELECT * FROM recharge_requests WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as RechargeRequest;
}

export function reviewRechargeRequest(input: {
  id: number;
  status: string;
  adminUsername?: string;
  adminNote?: string;
}) {
  const status = input.status.trim();
  if (!["approved", "rejected"].includes(status)) {
    throw new Error("充值申请状态不正确");
  }
  const request = db
    .prepare("SELECT * FROM recharge_requests WHERE id = ?")
    .get(input.id) as RechargeRequest | undefined;
  if (!request) throw new Error("充值申请不存在");
  if (request.status !== "pending") throw new Error("充值申请已处理，不能重复审核");

  const adminNote = String(input.adminNote || "").trim();
  if (adminNote.length > 500) throw new Error("审核备注最多 500 个字");
  const now = nowIso();

  db.exec("BEGIN IMMEDIATE");
  try {
    if (status === "approved") {
      const customer = getCustomer(request.customer_id);
      if (!customer) throw new Error("客户不存在");
      const nextBalance = customer.balance_cents + request.amount_cents;
      db.prepare("UPDATE customers SET balance_cents = ? WHERE id = ?").run(
        nextBalance,
        request.customer_id,
      );
      db.prepare(
        "INSERT INTO balance_ledger (customer_id, type, amount_cents, balance_after_cents, note, created_at) VALUES (?, 'recharge', ?, ?, ?, ?)",
      ).run(
        request.customer_id,
        request.amount_cents,
        nextBalance,
        `充值申请 #${request.id}${request.note ? `：${request.note}` : ""}`,
        now,
      );
    }
    db.prepare(
      `UPDATE recharge_requests
       SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(status, adminNote || null, input.adminUsername || null, now, now, input.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const customerSelectSql = `
  SELECT
    customers.*,
    COALESCE(customer_groups.name, '默认分组') AS group_name,
    COALESCE(customer_groups.price_multiplier_bps, 10000) AS price_multiplier_bps
  FROM customers
  LEFT JOIN customer_groups ON customer_groups.id = customers.group_id
`;

function normalizeCustomerGroupName(value: string) {
  const name = String(value || "").trim();
  if (!name) throw new Error("分组名称不能为空");
  if (name.length > 40) throw new Error("分组名称最多 40 个字");
  return name;
}

function normalizePriceMultiplierBps(value: string | number) {
  const text = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,4})?$/.test(text)) {
    throw new Error("价格倍率必须是非负数字，最多四位小数");
  }
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0 || number > 100) {
    throw new Error("价格倍率必须大于 0 且不超过 100");
  }
  return Math.round(number * 10000);
}

export function listCustomerGroups() {
  return db
    .prepare("SELECT * FROM customer_groups ORDER BY is_default DESC, id ASC")
    .all() as CustomerGroup[];
}

export function getCustomerGroup(id: number) {
  return db.prepare("SELECT * FROM customer_groups WHERE id = ?").get(id) as
    | CustomerGroup
    | undefined;
}

export function upsertCustomerGroup(input: {
  id?: number;
  name: string;
  priceMultiplier: string | number;
  isDefault: boolean;
}) {
  const name = normalizeCustomerGroupName(input.name);
  const priceMultiplierBps = normalizePriceMultiplierBps(input.priceMultiplier);
  const now = nowIso();

  db.exec("BEGIN IMMEDIATE");
  try {
    if (input.isDefault) {
      db.prepare("UPDATE customer_groups SET is_default = 0").run();
    }

    let groupId = Number(input.id || 0);
    if (groupId) {
      const existing = getCustomerGroup(groupId);
      if (!existing) throw new Error("客户分组不存在");
      db.prepare(
        `UPDATE customer_groups
         SET name = ?, price_multiplier_bps = ?, is_default = ?, updated_at = ?
         WHERE id = ?`,
      ).run(name, priceMultiplierBps, input.isDefault ? 1 : 0, now, groupId);
    } else {
      const result = db
        .prepare(
          `INSERT INTO customer_groups (
            name,
            price_multiplier_bps,
            is_default,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(name, priceMultiplierBps, input.isDefault ? 1 : 0, now, now);
      groupId = Number(result.lastInsertRowid);
    }

    const defaultCount = db
      .prepare("SELECT COUNT(*) AS count FROM customer_groups WHERE is_default = 1")
      .get() as { count: number };
    if (!defaultCount.count) {
      db.prepare("UPDATE customer_groups SET is_default = 1 WHERE id = ?").run(groupId);
    }

    db.exec("COMMIT");
    return getCustomerGroup(groupId)!;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function setCustomerGroup(customerId: number, groupId: number) {
  const customer = getCustomer(customerId);
  if (!customer) throw new Error("客户不存在");
  const group = getCustomerGroup(groupId);
  if (!group) throw new Error("客户分组不存在");
  db.prepare("UPDATE customers SET group_id = ? WHERE id = ?").run(groupId, customerId);
}

export function listCustomers() {
  return db.prepare(`${customerSelectSql} ORDER BY customers.id DESC`).all() as Customer[];
}

export function searchCustomers(query: string) {
  const text = query.trim();
  if (!text) return listCustomers();
  return db
    .prepare(
      `${customerSelectSql}
       WHERE customers.name LIKE ? OR customers.login_username LIKE ?
       ORDER BY customers.id DESC`,
    )
    .all(`%${text}%`, `%${text}%`) as Customer[];
}

export function getCustomer(id: number) {
  return db.prepare(`${customerSelectSql} WHERE customers.id = ?`).get(id) as
    | Customer
    | undefined;
}

export function getCustomerByLoginUsername(username: string) {
  return db.prepare(`${customerSelectSql} WHERE customers.login_username = ?`).get(username) as
    | Customer
    | undefined;
}

function normalizeCustomerLoginUsername(value: string | null | undefined) {
  const username = String(value || "").trim();
  if (!username) return null;
  if (!/^[A-Za-z0-9_.@-]{3,64}$/.test(username)) {
    throw new Error("客户登录账号只能使用 3-64 位字母、数字、点、下划线、@ 或短横线");
  }
  return username;
}

function normalizeCustomerPassword(value: string | null | undefined) {
  const password = String(value || "");
  if (!password) return null;
  if (password.length < 6) throw new Error("客户登录密码至少 6 位");
  return password;
}

export function createCustomer(input: string | {
  name: string;
  loginUsername?: string;
  loginPassword?: string;
  groupId?: number;
}) {
  const name = typeof input === "string" ? input : input.name;
  const loginUsername =
    typeof input === "string" ? null : normalizeCustomerLoginUsername(input.loginUsername);
  const loginPassword =
    typeof input === "string" ? null : normalizeCustomerPassword(input.loginPassword);
  const groupId = typeof input === "string" ? 1 : Number(input.groupId || 1);
  if (!getCustomerGroup(groupId)) throw new Error("客户分组不存在");
  if ((loginUsername && !loginPassword) || (!loginUsername && loginPassword)) {
    throw new Error("客户登录账号和密码需要同时填写");
  }
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO customers (
        name,
        group_id,
        login_username,
        login_password_hash,
        login_frozen,
        balance_cents,
        frozen_cents,
        is_active,
        created_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, 1, ?)`,
    )
    .run(
      name,
      groupId,
      loginUsername,
      loginPassword ? hashPassword(loginPassword) : null,
      now,
    );
  return getCustomer(Number(result.lastInsertRowid))!;
}

export function setCustomerLogin(input: {
  customerId: number;
  loginUsername: string;
  loginPassword: string;
}) {
  const customer = getCustomer(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const loginUsername = normalizeCustomerLoginUsername(input.loginUsername);
  const loginPassword = normalizeCustomerPassword(input.loginPassword);
  if (!loginUsername || !loginPassword) throw new Error("客户登录账号和密码不能为空");
  db.prepare(
    "UPDATE customers SET login_username = ?, login_password_hash = ?, login_frozen = 0 WHERE id = ?",
  ).run(loginUsername, hashPassword(loginPassword), input.customerId);
}

export function setCustomerLoginFrozen(customerId: number, frozen: boolean) {
  const customer = getCustomer(customerId);
  if (!customer) throw new Error("客户不存在");
  if (!customer.login_username || !customer.login_password_hash) {
    throw new Error("客户尚未开通登录账号");
  }
  db.prepare(
    "UPDATE customers SET login_frozen = ? WHERE id = ?",
  ).run(frozen ? 1 : 0, customerId);
}

export function verifyCustomerLogin(username: string, password: string) {
  const customer = getCustomerByLoginUsername(username.trim());
  if (
    !customer ||
    !customer.login_password_hash ||
    !verifyPassword(password, customer.login_password_hash) ||
    customer.login_frozen ||
    !customer.is_active
  ) {
    return null;
  }
  db.prepare("UPDATE customers SET last_login_at = ? WHERE id = ?").run(nowIso(), customer.id);
  return getCustomer(customer.id)!;
}

export function updateCustomerPassword(input: {
  customerId: number;
  currentPassword: string;
  newPassword: string;
}) {
  const customer = getCustomer(input.customerId);
  if (!customer || !customer.login_password_hash) {
    throw new Error("客户登录账号不存在");
  }
  if (customer.login_frozen) {
    throw new Error("客户中心登录已冻结");
  }
  if (!verifyPassword(input.currentPassword, customer.login_password_hash)) {
    throw new Error("当前密码错误");
  }
  const newPassword = normalizeCustomerPassword(input.newPassword);
  if (!newPassword) throw new Error("新密码不能为空");
  db.prepare("UPDATE customers SET login_password_hash = ? WHERE id = ?").run(
    hashPassword(newPassword),
    input.customerId,
  );
}

export function setCustomerActive(id: number, active: boolean) {
  db.prepare("UPDATE customers SET is_active = ? WHERE id = ?").run(active ? 1 : 0, id);
}

export function addBalance(customerId: number, yuan: string | number, note = "手动充值") {
  const cents = yuanToCents(yuan);
  if (cents <= 0) throw new Error("充值金额必须大于 0");

  db.exec("BEGIN IMMEDIATE");
  try {
    const customer = getCustomer(customerId);
    if (!customer) throw new Error("客户不存在");
    const nextBalance = customer.balance_cents + cents;
    db.prepare("UPDATE customers SET balance_cents = ? WHERE id = ?").run(
      nextBalance,
      customerId,
    );
    db.prepare(
      "INSERT INTO balance_ledger (customer_id, type, amount_cents, balance_after_cents, note, created_at) VALUES (?, 'recharge', ?, ?, ?, ?)",
    ).run(customerId, cents, nextBalance, note, nowIso());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createCustomerApiKey(
  customerId: number,
  name: string,
  options: {
    rateLimitPerMinute?: number;
    dailyQuotaYuan?: string | number;
    monthlyQuotaYuan?: string | number;
    totalQuotaYuan?: string | number;
    allowedModels?: string;
    maxTokensLimit?: number;
  } = {},
) {
  const customer = getCustomer(customerId);
  if (!customer) throw new Error("客户不存在");
  const nextName = String(name || "默认 Key").trim();
  if (!nextName) throw new Error("Key 名称不能为空");
  const rateLimitPerMinute = Number(options.rateLimitPerMinute ?? 60);
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 0 || rateLimitPerMinute > 100000) {
    throw new Error("限速必须是 0 到 100000 之间的整数");
  }
  const maxTokensLimit = Number(options.maxTokensLimit || 0);
  if (!Number.isInteger(maxTokensLimit) || maxTokensLimit < 0 || maxTokensLimit > 1_000_000) {
    throw new Error("max_tokens 上限必须是 0 到 1000000 之间的整数");
  }

  const apiKey = createApiKey();
  const preview = apiKey.slice(0, 12) + "..." + apiKey.slice(-6);
  db.prepare(
    `INSERT INTO api_keys (
      customer_id,
      name,
      key_hash,
      key_preview,
      encrypted_key,
      rate_limit_per_minute,
      daily_quota_cents,
      monthly_quota_cents,
      total_quota_cents,
      allowed_models,
      max_tokens_limit,
      is_active,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(
    customerId,
    nextName,
    hashApiKey(apiKey),
    preview,
    encryptText(apiKey),
    rateLimitPerMinute,
    normalizeQuotaCents(options.dailyQuotaYuan),
    normalizeQuotaCents(options.monthlyQuotaYuan),
    normalizeQuotaCents(options.totalQuotaYuan),
    normalizeModelList(options.allowedModels),
    maxTokensLimit,
    nowIso(),
  );
  const row = db.prepare("SELECT id FROM api_keys WHERE key_hash = ?").get(hashApiKey(apiKey)) as {
    id: number;
  };
  return { id: row.id, apiKey, preview };
}

export function listApiKeys(customerId?: number) {
  const sql = `
    SELECT api_keys.*, customers.name AS customer_name
    FROM api_keys
    JOIN customers ON customers.id = api_keys.customer_id
    WHERE api_keys.deleted_at IS NULL
    ${customerId ? "AND api_keys.customer_id = ?" : ""}
    ORDER BY api_keys.id DESC
  `;
  return (customerId
    ? db.prepare(sql).all(customerId)
    : db.prepare(sql).all()) as Array<ApiKeyRecord & { customer_name: string }>;
}

export function listApiKeysForAdmin(customerId?: number) {
  return listApiKeys(customerId).map((key) => ({
    ...key,
    full_key: decryptText(key.encrypted_key),
    usage_cents: getApiKeyUsageCents(key.id),
  }));
}

export function setApiKeyActive(id: number, active: boolean) {
  db.prepare("UPDATE api_keys SET is_active = ? WHERE id = ? AND deleted_at IS NULL").run(
    active ? 1 : 0,
    id,
  );
}

export function renameApiKey(id: number, name: string) {
  const nextName = name.trim();
  if (!nextName) throw new Error("Key 名称不能为空");
  db.prepare("UPDATE api_keys SET name = ? WHERE id = ? AND deleted_at IS NULL").run(
    nextName,
    id,
  );
}

export function updateApiKeyRateLimit(id: number, limit: number) {
  if (!Number.isInteger(limit) || limit < 0 || limit > 100000) {
    throw new Error("限速必须是 0 到 100000 之间的整数");
  }
  db.prepare(
    "UPDATE api_keys SET rate_limit_per_minute = ? WHERE id = ? AND deleted_at IS NULL",
  ).run(limit, id);
}

function normalizeQuotaCents(value: string | number | null | undefined) {
  const text = String(value ?? "0").trim();
  if (!text) return 0;
  const cents = yuanToCents(text);
  if (cents < 0) throw new Error("额度不能小于 0");
  return cents;
}

function normalizeModelList(value: string | null | undefined) {
  const models = String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return models.length ? Array.from(new Set(models)).join(",") : null;
}

function normalizeProvider(value: string | null | undefined) {
  const provider = String(value || "deepseek").trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,32}$/.test(provider)) {
    throw new Error("渠道类型只能使用 2-32 位字母、数字、下划线或短横线");
  }
  return provider;
}

function normalizeChannelProtocol(value: string | null | undefined) {
  const protocol = String(value || "openai-compatible").trim().toLowerCase();
  if (!["openai-compatible", "anthropic"].includes(protocol)) {
    throw new Error("渠道协议只能是 OpenAI 兼容或 Anthropic / Claude");
  }
  return protocol;
}

function normalizeChannelBaseUrl(value: string | null | undefined) {
  const baseUrl = String(value || "").trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("渠道 Base URL 不能为空");
  try {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("渠道 Base URL 必须是 http 或 https");
    }
  } catch {
    throw new Error("渠道 Base URL 格式不正确");
  }
  return baseUrl;
}

function channelKeyPreview(apiKey: string | null) {
  if (!apiKey) return null;
  if (apiKey.length <= 12) return `${apiKey.slice(0, 4)}...`;
  return `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}`;
}

export function updateApiKeyLimits(input: {
  id: number;
  dailyQuotaYuan?: string | number;
  monthlyQuotaYuan?: string | number;
  totalQuotaYuan?: string | number;
  allowedModels?: string;
  maxTokensLimit?: number;
}) {
  const maxTokensLimit = Number(input.maxTokensLimit || 0);
  if (!Number.isInteger(maxTokensLimit) || maxTokensLimit < 0 || maxTokensLimit > 1_000_000) {
    throw new Error("max_tokens 上限必须是 0 到 1000000 之间的整数");
  }

  db.prepare(
    `UPDATE api_keys
     SET daily_quota_cents = ?,
         monthly_quota_cents = ?,
         total_quota_cents = ?,
         allowed_models = ?,
         max_tokens_limit = ?
     WHERE id = ? AND deleted_at IS NULL`,
  ).run(
    normalizeQuotaCents(input.dailyQuotaYuan),
    normalizeQuotaCents(input.monthlyQuotaYuan),
    normalizeQuotaCents(input.totalQuotaYuan),
    normalizeModelList(input.allowedModels),
    maxTokensLimit,
    input.id,
  );
}

export function updateApiKeyByCustomer(input: {
  id: number;
  customerId: number;
  name: string;
  rateLimitPerMinute?: number;
  dailyQuotaYuan?: string | number;
  monthlyQuotaYuan?: string | number;
  totalQuotaYuan?: string | number;
  allowedModels?: string;
  maxTokensLimit?: number;
}) {
  const name = input.name.trim();
  if (!name) throw new Error("Key 名称不能为空");
  const rateLimitPerMinute = Number(input.rateLimitPerMinute ?? 60);
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 0 || rateLimitPerMinute > 100000) {
    throw new Error("限速必须是 0 到 100000 之间的整数");
  }
  const maxTokensLimit = Number(input.maxTokensLimit || 0);
  if (!Number.isInteger(maxTokensLimit) || maxTokensLimit < 0 || maxTokensLimit > 1_000_000) {
    throw new Error("max_tokens 上限必须是 0 到 1000000 之间的整数");
  }

  const result = db
    .prepare(
      `UPDATE api_keys
       SET name = ?,
           rate_limit_per_minute = ?,
           daily_quota_cents = ?,
           monthly_quota_cents = ?,
           total_quota_cents = ?,
           allowed_models = ?,
           max_tokens_limit = ?
       WHERE id = ? AND customer_id = ? AND deleted_at IS NULL`,
    )
    .run(
      name,
      rateLimitPerMinute,
      normalizeQuotaCents(input.dailyQuotaYuan),
      normalizeQuotaCents(input.monthlyQuotaYuan),
      normalizeQuotaCents(input.totalQuotaYuan),
      normalizeModelList(input.allowedModels),
      maxTokensLimit,
      input.id,
      input.customerId,
    );
  if (!result.changes) throw new Error("Key 不存在或无权编辑");
}

export function listUpstreamChannels(includeDeleted = false) {
  const sql = includeDeleted
    ? "SELECT * FROM upstream_channels ORDER BY priority ASC, id ASC"
    : "SELECT * FROM upstream_channels WHERE deleted_at IS NULL ORDER BY priority ASC, id ASC";
  return db.prepare(sql).all() as UpstreamChannel[];
}

export function listUpstreamChannelsForAdmin(includeDeleted = false) {
  return listUpstreamChannels(includeDeleted).map((channel) => ({
    ...channel,
    full_api_key: decryptText(channel.encrypted_api_key),
  }));
}

export function listActiveUpstreamChannelsForModel(model: ModelConfig) {
  const now = nowIso();
  const rows = db
    .prepare(
      `SELECT * FROM upstream_channels
       WHERE is_active = 1
         AND deleted_at IS NULL
         AND protocol = 'openai-compatible'
         AND (cooldown_until IS NULL OR cooldown_until <= ?)
       ORDER BY priority ASC, id ASC`,
    )
    .all(now) as UpstreamChannel[];
  return rows.filter((channel) => {
    const providersMatch = channel.provider === model.provider;
    if (!providersMatch) return false;
    const models = (channel.models || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return !models.length || models.includes(model.upstream_name) || models.includes(model.public_name);
  });
}

export function listActiveAnthropicChannelsForModel(model: ModelConfig) {
  const now = nowIso();
  const rows = db
    .prepare(
      `SELECT * FROM upstream_channels
       WHERE is_active = 1
         AND deleted_at IS NULL
         AND protocol = 'anthropic'
         AND (cooldown_until IS NULL OR cooldown_until <= ?)
       ORDER BY priority ASC, id ASC`,
    )
    .all(now) as UpstreamChannel[];
  return rows.filter((channel) => {
    if (channel.provider !== model.provider) return false;
    const models = (channel.models || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return !models.length || models.includes(model.upstream_name) || models.includes(model.public_name);
  });
}

export function getUpstreamChannel(id: number) {
  return db
    .prepare("SELECT * FROM upstream_channels WHERE id = ? AND deleted_at IS NULL")
    .get(id) as UpstreamChannel | undefined;
}

export function upsertUpstreamChannel(input: {
  id?: number;
  name: string;
  provider?: string;
  protocol?: string;
  baseUrl: string;
  apiKey?: string;
  models?: string;
  priority?: number;
  isActive: boolean;
}) {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("渠道名称不能为空");
  const provider = normalizeProvider(input.provider);
  const protocol = normalizeChannelProtocol(input.protocol);
  const baseUrl = normalizeChannelBaseUrl(input.baseUrl);
  const models = normalizeModelList(input.models);
  const priority = Number(input.priority || 0);
  if (!Number.isInteger(priority) || priority < 0 || priority > 100000) {
    throw new Error("渠道优先级必须是 0 到 100000 之间的整数");
  }
  const apiKey = String(input.apiKey || "").trim();
  const now = nowIso();

  if (input.id) {
    const existing = getUpstreamChannel(input.id);
    if (!existing) throw new Error("渠道不存在");
    const encryptedApiKey = apiKey ? encryptText(apiKey) : existing.encrypted_api_key;
    const preview = apiKey ? channelKeyPreview(apiKey) : existing.api_key_preview;
    db.prepare(
      `UPDATE upstream_channels
       SET name = ?,
           provider = ?,
           protocol = ?,
           base_url = ?,
           encrypted_api_key = ?,
           api_key_preview = ?,
           models = ?,
           priority = ?,
           is_active = ?,
           updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    ).run(
      name,
      provider,
      protocol,
      baseUrl,
      encryptedApiKey,
      preview,
      models,
      priority,
      input.isActive ? 1 : 0,
      now,
      input.id,
    );
    return getUpstreamChannel(input.id)!;
  }

  if (!apiKey) throw new Error("新建渠道必须填写 API Key");
  const result = db
    .prepare(
      `INSERT INTO upstream_channels (
        name,
        provider,
        protocol,
        base_url,
        encrypted_api_key,
        api_key_preview,
        models,
        priority,
        is_active,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      provider,
      protocol,
      baseUrl,
      encryptText(apiKey),
      channelKeyPreview(apiKey),
      models,
      priority,
      input.isActive ? 1 : 0,
      now,
      now,
    );
  return getUpstreamChannel(Number(result.lastInsertRowid))!;
}

export function setUpstreamChannelActive(id: number, active: boolean) {
  db.prepare(
    "UPDATE upstream_channels SET is_active = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).run(active ? 1 : 0, nowIso(), id);
}

export function deleteUpstreamChannel(id: number) {
  db.prepare(
    "UPDATE upstream_channels SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).run(nowIso(), nowIso(), id);
}

export function getUpstreamChannelApiKey(channel: UpstreamChannel) {
  return decryptText(channel.encrypted_api_key);
}

export function updateUpstreamChannelTestResult(input: {
  id: number;
  status: string;
  message: string;
}) {
  db.prepare(
    `UPDATE upstream_channels
     SET last_test_at = ?,
         last_test_status = ?,
         last_test_message = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nowIso(),
    input.status,
    input.message.slice(0, 1000),
    nowIso(),
    input.id,
  );
}

export function recordUpstreamChannelSuccess(id: number) {
  db.prepare(
    `UPDATE upstream_channels
     SET consecutive_failures = 0,
         cooldown_until = NULL,
         updated_at = ?
     WHERE id = ?`,
  ).run(nowIso(), id);
}

export function recordUpstreamChannelFailure(input: {
  id: number;
  message: string;
  cooldownMinutes: number;
}) {
  const channel = getUpstreamChannel(input.id);
  if (!channel) return;
  const failures = Number(channel.consecutive_failures || 0) + 1;
  const cooldownUntil =
    failures >= 2
      ? new Date(Date.now() + Math.max(1, input.cooldownMinutes) * 60_000).toISOString()
      : null;
  db.prepare(
    `UPDATE upstream_channels
     SET consecutive_failures = ?,
         cooldown_until = ?,
         last_test_status = 'failed',
         last_test_message = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(failures, cooldownUntil, input.message.slice(0, 1000), nowIso(), input.id);
}

export function getApiKeyUsageCents(apiKeyId: number) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const row = db
    .prepare(
      `SELECT
        COALESCE(SUM(cost_cents), 0) AS total_cents,
        COALESCE(SUM(CASE WHEN substr(created_at, 1, 10) = ? THEN cost_cents ELSE 0 END), 0) AS today_cents,
        COALESCE(SUM(CASE WHEN substr(created_at, 1, 7) = ? THEN cost_cents ELSE 0 END), 0) AS month_cents
       FROM call_logs
       WHERE api_key_id = ? AND status = 'succeeded'`,
    )
    .get(today, month, apiKeyId) as {
    total_cents: number;
    today_cents: number;
    month_cents: number;
  };
  return row;
}

export function estimateBillableCents(input: {
  promptTokens: number;
  completionTokens: number;
  model: ModelConfig;
  priceMultiplierBps?: number;
}) {
  const priceMultiplierBps = input.priceMultiplierBps ?? 10000;
  return microCentsToBillableCents(
    Math.ceil(
      (costMicroCents(
        input.promptTokens,
        input.completionTokens,
        input.model.input_price_micro_cents_per_million,
        input.model.output_price_micro_cents_per_million,
      ) *
        priceMultiplierBps) /
        10000,
    ),
  );
}

export function validateApiKeyRequestLimits(input: {
  apiKey: ApiKeyRecord;
  model: ModelConfig;
  customer: Customer;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
}) {
  const allowedModels = (input.apiKey.allowed_models || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowedModels.length && !allowedModels.includes(input.model.public_name)) {
    throw new Error(`该 Key 不允许使用模型：${input.model.public_name}`);
  }

  if (
    input.apiKey.max_tokens_limit > 0 &&
    input.estimatedCompletionTokens > input.apiKey.max_tokens_limit
  ) {
    throw new Error(
      `max_tokens 超过该 Key 上限：最多 ${input.apiKey.max_tokens_limit}`,
    );
  }

  const estimatedCents = estimateBillableCents({
    promptTokens: input.estimatedPromptTokens,
    completionTokens: input.estimatedCompletionTokens,
    model: input.model,
    priceMultiplierBps: input.customer.price_multiplier_bps ?? 10000,
  });
  const usage = getApiKeyUsageCents(input.apiKey.id);
  const checks = [
    {
      name: "每日额度",
      limit: input.apiKey.daily_quota_cents,
      used: usage.today_cents,
    },
    {
      name: "每月额度",
      limit: input.apiKey.monthly_quota_cents,
      used: usage.month_cents,
    },
    {
      name: "总额度",
      limit: input.apiKey.total_quota_cents,
      used: usage.total_cents,
    },
  ];

  for (const check of checks) {
    if (check.limit > 0 && check.used + estimatedCents > check.limit) {
      throw new Error(
        `${check.name}不足：剩余 ¥${centsToYuan(Math.max(0, check.limit - check.used))}，本次预计需要 ¥${centsToYuan(estimatedCents)}`,
      );
    }
  }
}

export function deleteApiKey(id: number) {
  db.prepare("UPDATE api_keys SET is_active = 0, deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(
    nowIso(),
    id,
  );
}

export function deleteApiKeyByCustomer(id: number, customerId: number) {
  const result = db
    .prepare(
      "UPDATE api_keys SET is_active = 0, deleted_at = ? WHERE id = ? AND customer_id = ? AND deleted_at IS NULL",
    )
    .run(nowIso(), id, customerId);
  if (!result.changes) throw new Error("Key 不存在或无权删除");
}

export function authenticateApiKey(rawKey: string): AuthContext | null {
  const row = db
    .prepare(
      `SELECT
        api_keys.*,
        customers.id AS c_id,
        customers.name AS c_name,
        customers.group_id AS c_group_id,
        customer_groups.name AS c_group_name,
        customer_groups.price_multiplier_bps AS c_price_multiplier_bps,
        customers.login_username AS c_login_username,
        customers.login_password_hash AS c_login_password_hash,
        customers.login_frozen AS c_login_frozen,
        customers.last_login_at AS c_last_login_at,
        customers.balance_cents AS c_balance_cents,
        customers.frozen_cents AS c_frozen_cents,
        customers.is_active AS c_is_active,
        customers.created_at AS c_created_at
      FROM api_keys
      JOIN customers ON customers.id = api_keys.customer_id
      LEFT JOIN customer_groups ON customer_groups.id = customers.group_id
      WHERE api_keys.key_hash = ? AND api_keys.deleted_at IS NULL`,
    )
    .get(hashApiKey(rawKey)) as
    | (ApiKeyRecord & {
        c_id: number;
        c_name: string;
        c_group_id: number;
        c_group_name: string | null;
        c_price_multiplier_bps: number | null;
        c_login_username: string | null;
        c_login_password_hash: string | null;
        c_login_frozen: number;
        c_last_login_at: string | null;
        c_balance_cents: number;
        c_frozen_cents: number;
        c_is_active: number;
        c_created_at: string;
      })
    | undefined;

  if (!row || !row.is_active || !row.c_is_active) return null;
  db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(nowIso(), row.id);
  return {
    apiKey: row,
    customer: {
      id: row.c_id,
      name: row.c_name,
      group_id: row.c_group_id || 1,
      group_name: row.c_group_name || "默认分组",
      price_multiplier_bps: row.c_price_multiplier_bps || 10000,
      login_username: row.c_login_username,
      login_password_hash: row.c_login_password_hash,
      login_frozen: row.c_login_frozen,
      last_login_at: row.c_last_login_at,
      balance_cents: row.c_balance_cents,
      frozen_cents: row.c_frozen_cents,
      is_active: row.c_is_active,
      created_at: row.c_created_at,
    },
  };
}

export function listModels(includeDisabled = false) {
  const sql = includeDisabled
    ? "SELECT * FROM model_configs WHERE deleted_at IS NULL ORDER BY id DESC"
    : "SELECT * FROM model_configs WHERE is_active = 1 AND deleted_at IS NULL ORDER BY public_name";
  return db.prepare(sql).all() as ModelConfig[];
}

export function getModelByPublicName(name: string) {
  return db.prepare("SELECT * FROM model_configs WHERE public_name = ? AND deleted_at IS NULL").get(name) as
    | ModelConfig
    | undefined;
}

export function deleteModel(id: number) {
  const model = db
    .prepare("SELECT * FROM model_configs WHERE id = ? AND deleted_at IS NULL")
    .get(id) as ModelConfig | undefined;
  if (!model) throw new Error("模型不存在");

  const callLogs = db.prepare("SELECT COUNT(*) AS n FROM call_logs WHERE model_id = ?").get(id) as {
    n: number;
  };
  const reservations = db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE model_id = ?").get(id) as {
    n: number;
  };

  if (Number(callLogs.n || 0) > 0 || Number(reservations.n || 0) > 0) {
    db.prepare("UPDATE model_configs SET is_active = 0, deleted_at = ?, updated_at = ? WHERE id = ?").run(
      nowIso(),
      nowIso(),
      id,
    );
    return { model, mode: "soft" as const };
  }

  db.prepare("DELETE FROM model_configs WHERE id = ?").run(id);
  return { model, mode: "hard" as const };
}

export function upsertModel(input: {
  publicName: string;
  upstreamName: string;
  provider?: string;
  cacheHitInputPriceYuan?: string | number;
  inputPriceYuan: string | number;
  outputPriceYuan: string | number;
  upstreamCacheHitInputCostYuan?: string | number;
  upstreamInputCostYuan?: string | number;
  upstreamOutputCostYuan?: string | number;
  isActive: boolean;
}) {
  const now = nowIso();
  const existing = getModelByPublicName(input.publicName);
  const provider = normalizeProvider(input.provider);
  const cacheHitInputPriceYuan = input.cacheHitInputPriceYuan ?? input.inputPriceYuan;
  const upstreamCacheHitInputCostYuan =
    input.upstreamCacheHitInputCostYuan ?? input.upstreamInputCostYuan ?? 0;
  const upstreamInputCostYuan = input.upstreamInputCostYuan ?? 0;
  const upstreamOutputCostYuan = input.upstreamOutputCostYuan ?? 0;
  const values = [
    input.upstreamName,
    provider,
    priceYuanToMicroCents(cacheHitInputPriceYuan),
    priceYuanToMicroCents(input.inputPriceYuan),
    priceYuanToMicroCents(input.outputPriceYuan),
    priceYuanToMicroCents(upstreamCacheHitInputCostYuan),
    priceYuanToMicroCents(upstreamInputCostYuan),
    priceYuanToMicroCents(upstreamOutputCostYuan),
    input.isActive ? 1 : 0,
    now,
  ];

  if (existing) {
    db.prepare(
      `UPDATE model_configs
       SET upstream_name = ?,
           provider = ?,
           cache_hit_input_price_micro_cents_per_million = ?,
           input_price_micro_cents_per_million = ?,
           output_price_micro_cents_per_million = ?,
           upstream_cache_hit_input_cost_micro_cents_per_million = ?,
           upstream_input_cost_micro_cents_per_million = ?,
           upstream_output_cost_micro_cents_per_million = ?,
           is_active = ?,
           updated_at = ?
       WHERE public_name = ?`,
    ).run(...values, input.publicName);
    return;
  }

  db.prepare(
    `INSERT INTO model_configs (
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
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.publicName,
    input.upstreamName,
    provider,
    priceYuanToMicroCents(cacheHitInputPriceYuan),
    priceYuanToMicroCents(input.inputPriceYuan),
    priceYuanToMicroCents(input.outputPriceYuan),
    priceYuanToMicroCents(upstreamCacheHitInputCostYuan),
    priceYuanToMicroCents(upstreamInputCostYuan),
    priceYuanToMicroCents(upstreamOutputCostYuan),
    input.isActive ? 1 : 0,
    now,
    now,
  );
}

export function reserveBalance(input: {
  customerId: number;
  apiKeyId: number;
  model: ModelConfig;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
}) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const customer = getCustomer(input.customerId);
    if (!customer) throw new Error("客户不存在");
    if (!customer.is_active) throw new Error("客户已禁用");
    const estimatedMicroCents = costMicroCents(
      input.estimatedPromptTokens,
      input.estimatedCompletionTokens,
      input.model.input_price_micro_cents_per_million,
      input.model.output_price_micro_cents_per_million,
    );
    const reservedCents = microCentsToBillableCents(
      Math.ceil((estimatedMicroCents * (customer.price_multiplier_bps ?? 10000)) / 10000),
    );
    if (customer.balance_cents < reservedCents) {
      throw new Error(
        `余额不足：需要预扣 ¥${centsToYuan(reservedCents)}，当前可用 ¥${centsToYuan(customer.balance_cents)}`,
      );
    }

    const nextBalance = customer.balance_cents - reservedCents;
    const nextFrozen = customer.frozen_cents + reservedCents;
    db.prepare("UPDATE customers SET balance_cents = ?, frozen_cents = ? WHERE id = ?").run(
      nextBalance,
      nextFrozen,
      input.customerId,
    );

    const now = nowIso();
    const result = db
      .prepare(
        `INSERT INTO reservations (
          customer_id,
          api_key_id,
          model_id,
          status,
          estimated_prompt_tokens,
          estimated_completion_tokens,
          reserved_cents,
          created_at
        ) VALUES (?, ?, ?, 'reserved', ?, ?, ?, ?)`,
      )
      .run(
        input.customerId,
        input.apiKeyId,
        input.model.id,
        input.estimatedPromptTokens,
        input.estimatedCompletionTokens,
        reservedCents,
        now,
      );

    const reservationId = Number(result.lastInsertRowid);
    db.prepare(
      `INSERT INTO balance_ledger (
        customer_id,
        type,
        amount_cents,
        balance_after_cents,
        reservation_id,
        note,
        created_at
      ) VALUES (?, 'reserve', ?, ?, ?, ?, ?)`,
    ).run(
      input.customerId,
      -reservedCents,
      nextBalance,
      reservationId,
      `预扣 ${input.model.public_name}`,
      now,
    );
    db.exec("COMMIT");
    return getReservation(reservationId)!;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getReservation(id: number) {
  return db.prepare("SELECT * FROM reservations WHERE id = ?").get(id) as
    | Reservation
    | undefined;
}

export function settleReservation(input: {
  reservationId: number;
  promptTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  completionTokens: number;
  model: ModelConfig;
}) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const reservation = getReservation(input.reservationId);
    if (!reservation || reservation.status !== "reserved") {
      db.exec("COMMIT");
      return reservation?.actual_cents ?? 0;
    }
    const promptCacheHitTokens = Math.max(0, input.promptCacheHitTokens ?? 0);
    const promptCacheMissTokens = Math.max(
      0,
      input.promptCacheMissTokens ?? input.promptTokens - promptCacheHitTokens,
    );
    const customer = getCustomer(reservation.customer_id);
    if (!customer) throw new Error("客户不存在");
    const actualMicroCents = costMicroCentsDetailed({
      promptCacheHitTokens,
      promptCacheMissTokens,
      completionTokens: input.completionTokens,
      cacheHitInputPriceMicroCentsPerMillion:
        input.model.cache_hit_input_price_micro_cents_per_million,
      cacheMissInputPriceMicroCentsPerMillion:
        input.model.input_price_micro_cents_per_million,
      outputPriceMicroCentsPerMillion:
        input.model.output_price_micro_cents_per_million,
    });
    const actualCents = Math.min(
      reservation.reserved_cents,
      microCentsToBillableCents(
        Math.ceil((actualMicroCents * (customer.price_multiplier_bps ?? 10000)) / 10000),
      ),
    );
    const refundCents = reservation.reserved_cents - actualCents;

    const nextBalance = customer.balance_cents + refundCents;
    const nextFrozen = Math.max(0, customer.frozen_cents - reservation.reserved_cents);
    db.prepare("UPDATE customers SET balance_cents = ?, frozen_cents = ? WHERE id = ?").run(
      nextBalance,
      nextFrozen,
      reservation.customer_id,
    );
    db.prepare(
      `UPDATE reservations
       SET status = 'settled',
           actual_prompt_tokens = ?,
           actual_completion_tokens = ?,
           actual_cents = ?,
           settled_at = ?
       WHERE id = ?`,
    ).run(input.promptTokens, input.completionTokens, actualCents, nowIso(), reservation.id);

    if (refundCents > 0) {
      db.prepare(
        `INSERT INTO balance_ledger (
          customer_id,
          type,
          amount_cents,
          balance_after_cents,
          reservation_id,
          note,
          created_at
        ) VALUES (?, 'refund', ?, ?, ?, ?, ?)`,
      ).run(
        reservation.customer_id,
        refundCents,
        nextBalance,
        reservation.id,
        "按实际 token 退回预扣差额",
        nowIso(),
      );
    }
    db.exec("COMMIT");
    return actualCents;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function releaseReservation(reservationId: number, note = "请求失败，释放预扣") {
  db.exec("BEGIN IMMEDIATE");
  try {
    const reservation = getReservation(reservationId);
    if (!reservation || reservation.status !== "reserved") {
      db.exec("COMMIT");
      return;
    }
    const customer = getCustomer(reservation.customer_id);
    if (!customer) throw new Error("客户不存在");
    const nextBalance = customer.balance_cents + reservation.reserved_cents;
    const nextFrozen = Math.max(0, customer.frozen_cents - reservation.reserved_cents);
    db.prepare("UPDATE customers SET balance_cents = ?, frozen_cents = ? WHERE id = ?").run(
      nextBalance,
      nextFrozen,
      customer.id,
    );
    db.prepare(
      "UPDATE reservations SET status = 'released', settled_at = ? WHERE id = ?",
    ).run(nowIso(), reservation.id);
    db.prepare(
      `INSERT INTO balance_ledger (
        customer_id,
        type,
        amount_cents,
        balance_after_cents,
        reservation_id,
        note,
        created_at
      ) VALUES (?, 'release', ?, ?, ?, ?, ?)`,
    ).run(
      customer.id,
      reservation.reserved_cents,
      nextBalance,
      reservation.id,
      note,
      nowIso(),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createCallLog(input: {
  customerId: number;
  apiKeyId: number;
  modelId: number;
  reservationId?: number;
  requestId?: string;
  stream: boolean;
  status: string;
  httpStatus?: number;
}) {
  const result = db
    .prepare(
      `INSERT INTO call_logs (
        customer_id,
        api_key_id,
        model_id,
        reservation_id,
        request_id,
        stream,
        status,
        http_status,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.customerId,
      input.apiKeyId,
      input.modelId,
      input.reservationId ?? null,
      input.requestId ?? null,
      input.stream ? 1 : 0,
      input.status,
      input.httpStatus ?? null,
      nowIso(),
    );
  return Number(result.lastInsertRowid);
}

export function finishCallLog(
  id: number,
  input: {
    status: string;
    httpStatus?: number;
    promptTokens?: number;
    promptCacheHitTokens?: number;
    promptCacheMissTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    costCents?: number;
    errorMessage?: string;
    upstreamChannelId?: number | null;
    upstreamChannelName?: string | null;
  },
) {
  db.prepare(
    `UPDATE call_logs
     SET status = ?,
         http_status = ?,
         upstream_channel_id = ?,
         upstream_channel_name = ?,
         prompt_tokens = ?,
         prompt_cache_hit_tokens = ?,
         prompt_cache_miss_tokens = ?,
         completion_tokens = ?,
         total_tokens = ?,
         cost_cents = ?,
         error_message = ?,
         completed_at = ?
     WHERE id = ?`,
  ).run(
    input.status,
    input.httpStatus ?? null,
    input.upstreamChannelId ?? null,
    input.upstreamChannelName ?? null,
    input.promptTokens ?? null,
    input.promptCacheHitTokens ?? null,
    input.promptCacheMissTokens ?? null,
    input.completionTokens ?? null,
    input.totalTokens ?? null,
    input.costCents ?? null,
    input.errorMessage ?? null,
    nowIso(),
    id,
  );
}

export function listCallLogs(limit = 100, startDate?: string, endDate?: string) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (startDate) {
    where.push("call_logs.created_at >= ?");
    params.push(`${startDate}T00:00:00.000Z`);
  }
  if (endDate) {
    where.push("call_logs.created_at <= ?");
    params.push(`${endDate}T23:59:59.999Z`);
  }
  params.push(limit);

  return db
    .prepare(
      `SELECT
        call_logs.*,
        customers.name AS customer_name,
        api_keys.key_preview,
        model_configs.public_name AS model_name
       FROM call_logs
       JOIN customers ON customers.id = call_logs.customer_id
       JOIN api_keys ON api_keys.id = call_logs.api_key_id
       JOIN model_configs ON model_configs.id = call_logs.model_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY call_logs.id DESC
       LIMIT ?`,
    )
    .all(...params);
}

export function listCallLogsByCustomer(customerId: number, limit = 100) {
  return db
    .prepare(
      `SELECT
        call_logs.*,
        customers.name AS customer_name,
        api_keys.key_preview,
        model_configs.public_name AS model_name
       FROM call_logs
       JOIN customers ON customers.id = call_logs.customer_id
       JOIN api_keys ON api_keys.id = call_logs.api_key_id
       JOIN model_configs ON model_configs.id = call_logs.model_id
       WHERE call_logs.customer_id = ?
       ORDER BY call_logs.id DESC
       LIMIT ?`,
    )
    .all(customerId, limit);
}

export function listLedger(customerId?: number, limit = 100, startDate?: string, endDate?: string) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (customerId) {
    where.push("balance_ledger.customer_id = ?");
    params.push(customerId);
  }
  if (startDate) {
    where.push("balance_ledger.created_at >= ?");
    params.push(`${startDate}T00:00:00.000Z`);
  }
  if (endDate) {
    where.push("balance_ledger.created_at <= ?");
    params.push(`${endDate}T23:59:59.999Z`);
  }
  params.push(limit);

  const sql = `
    SELECT balance_ledger.*, customers.name AS customer_name
    FROM balance_ledger
    JOIN customers ON customers.id = balance_ledger.customer_id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY balance_ledger.id DESC
    LIMIT ?
  `;
  return db.prepare(sql).all(...params);
}

function callLogDateJoin(startDate?: string, endDate?: string) {
  const joins: string[] = ["call_logs.customer_id = customers.id"];
  const params: SqlValue[] = [];
  if (startDate) {
    joins.push("call_logs.created_at >= ?");
    params.push(`${startDate}T00:00:00.000Z`);
  }
  if (endDate) {
    joins.push("call_logs.created_at <= ?");
    params.push(`${endDate}T23:59:59.999Z`);
  }
  return { sql: joins.join(" AND "), params };
}

const upstreamCostSql = `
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
  ) / 1000000 AS INTEGER)
`;

export function getDashboardStats() {
  const customers = db
    .prepare(
      `SELECT
        COUNT(*) AS total_customers,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_customers,
        COALESCE(SUM(balance_cents), 0) AS total_balance_cents,
        COALESCE(SUM(frozen_cents), 0) AS total_frozen_cents
       FROM customers`,
    )
    .get() as Record<string, number>;

  const keys = db
    .prepare(
      `SELECT
        COUNT(*) AS total_keys,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_keys
       FROM api_keys`,
    )
    .get() as Record<string, number>;

  const models = db
    .prepare(
      `SELECT
        COUNT(*) AS total_models,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_models
       FROM model_configs`,
    )
    .get() as Record<string, number>;

  const calls = db
    .prepare(
      `SELECT
        COUNT(*) AS total_calls,
        COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
        COALESCE(SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_calls,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(cost_cents), 0) AS total_revenue_cents
       FROM call_logs`,
    )
    .get() as Record<string, number>;

  const cost = db
    .prepare(
      `SELECT
        COALESCE(SUM(
          CASE WHEN call_logs.status = 'succeeded' THEN
            ${upstreamCostSql}
          ELSE 0 END
        ), 0) AS total_cost_micro_cents
       FROM call_logs
       JOIN model_configs ON model_configs.id = call_logs.model_id`,
    )
    .get() as Record<string, number>;

  const today = new Date().toISOString().slice(0, 10);
  const todayCalls = db
    .prepare(
      `SELECT
        COUNT(*) AS today_calls,
        COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS today_succeeded_calls,
        COALESCE(SUM(total_tokens), 0) AS today_tokens,
        COALESCE(SUM(cost_cents), 0) AS today_revenue_cents
       FROM call_logs
       WHERE substr(created_at, 1, 10) = ?`,
    )
    .get(today) as Record<string, number>;

  const todayCost = db
    .prepare(
      `SELECT
        COALESCE(SUM(
          CASE WHEN call_logs.status = 'succeeded' THEN
            ${upstreamCostSql}
          ELSE 0 END
        ), 0) AS today_cost_micro_cents
       FROM call_logs
       JOIN model_configs ON model_configs.id = call_logs.model_id
       WHERE substr(call_logs.created_at, 1, 10) = ?`,
    )
    .get(today) as Record<string, number>;

  return {
    ...customers,
    ...keys,
    ...models,
    ...calls,
    ...cost,
    ...todayCalls,
    ...todayCost,
  };
}

export function getCustomerSummary(customerId: number) {
  const customer = getCustomer(customerId);
  if (!customer) return null;

  const usage = db
    .prepare(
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
            ${upstreamCostSql}
          ELSE 0 END
        ), 0) AS cost_micro_cents
       FROM call_logs
       JOIN model_configs ON model_configs.id = call_logs.model_id
       WHERE customer_id = ?`,
    )
    .get(customerId) as Record<string, number>;

  const finance = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN type = 'recharge' THEN amount_cents ELSE 0 END), 0) AS total_recharge_cents
       FROM balance_ledger
       WHERE customer_id = ?`,
    )
    .get(customerId) as Record<string, number>;

  const keyStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total_keys,
        COALESCE(SUM(CASE WHEN is_active = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS active_keys
       FROM api_keys
       WHERE customer_id = ? AND deleted_at IS NULL`,
    )
    .get(customerId) as Record<string, number>;

  return { customer, usage, finance, keyStats };
}

export function getCustomerUsageStats(
  customerQuery = "",
  startDate?: string,
  endDate?: string,
) {
  const join = callLogDateJoin(startDate, endDate);
  const where: string[] = [];
  const params: SqlValue[] = [...join.params];
  const text = customerQuery.trim();
  if (text) {
    where.push("customers.name LIKE ?");
    params.push(`%${text}%`);
  }

  const sql = `
    SELECT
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
      COALESCE(SUM(
        CASE WHEN call_logs.status = 'succeeded' THEN
          ${upstreamCostSql}
        ELSE 0 END
      ), 0) AS cost_micro_cents
    FROM customers
    LEFT JOIN call_logs ON ${join.sql}
    LEFT JOIN model_configs ON model_configs.id = call_logs.model_id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    GROUP BY customers.id
    ORDER BY revenue_cents DESC, total_calls DESC, customers.id DESC
  `;
  return db.prepare(sql).all(...params);
}

export function getModelUsageStats() {
  return db
    .prepare(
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
        COALESCE(SUM(
          CASE WHEN call_logs.status = 'succeeded' THEN
            ${upstreamCostSql}
          ELSE 0 END
        ), 0) AS cost_micro_cents
       FROM model_configs
       LEFT JOIN call_logs ON call_logs.model_id = model_configs.id
        WHERE model_configs.deleted_at IS NULL
       GROUP BY model_configs.id
       ORDER BY revenue_cents DESC, total_calls DESC`,
    )
    .all();
}
