import type { PoolClient } from "pg";
import { config } from "./config.js";
import { migratePostgres, pgPool } from "./postgres.js";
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

export async function migrateRuntime() {
  await migratePostgres();
}

type SqlValue = string | number | null;

function normalizeRow<T>(row: T): T {
  if (!row || typeof row !== "object") return row;
  const normalized: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const [key, value] of Object.entries(normalized)) {
    if (typeof value === "string" && /^-?\d+$/.test(value)) {
      const numeric = Number(value);
      if (Number.isSafeInteger(numeric)) normalized[key] = numeric;
    }
  }
  return normalized as T;
}

async function one<T>(sql: string, params: unknown[] = [], client: PoolClient | typeof pgPool = pgPool) {
  const result = await client.query(sql, params);
  return result.rows[0] ? normalizeRow(result.rows[0] as T) : undefined;
}

async function many<T>(sql: string, params: unknown[] = [], client: PoolClient | typeof pgPool = pgPool) {
  const result = await client.query(sql, params);
  return result.rows.map((row) => normalizeRow(row as T));
}

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>) {
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function customerPriceMultiplierBps(customer: Customer, client: PoolClient) {
  const group = await one<{ price_multiplier_bps: number }>(
    "SELECT price_multiplier_bps FROM customer_groups WHERE id = $1",
    [customer.group_id],
    client,
  );
  return group?.price_multiplier_bps ?? customer.price_multiplier_bps ?? 10000;
}

const customerSelectSql = `
  SELECT
    customers.*,
    COALESCE(customer_groups.name, '默认分组') AS group_name,
    COALESCE(customer_groups.price_multiplier_bps, 10000) AS price_multiplier_bps
  FROM customers
  LEFT JOIN customer_groups ON customer_groups.id = customers.group_id
`;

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
  ) / 1000000 AS BIGINT)
`;

function normalizeCustomerGroupName(value: string) {
  const name = String(value || "").trim();
  if (!name) throw new Error("客户分组名称不能为空");
  if (name.length > 40) throw new Error("客户分组名称最多 40 个字");
  return name;
}

function normalizePriceMultiplierBps(value: string | number) {
  const multiplier = Number(value);
  if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 100) {
    throw new Error("价格倍率必须大于 0 且不超过 100");
  }
  return Math.round(multiplier * 10000);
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

function callLogDateJoin(startDate?: string, endDate?: string) {
  const joins: string[] = ["call_logs.customer_id = customers.id"];
  const params: SqlValue[] = [];
  if (startDate) {
    joins.push("call_logs.created_at >= $" + (params.length + 1));
    params.push(`${startDate}T00:00:00.000Z`);
  }
  if (endDate) {
    joins.push("call_logs.created_at <= $" + (params.length + 1));
    params.push(`${endDate}T23:59:59.999Z`);
  }
  return { sql: joins.join(" AND "), params };
}

export async function getModelByPublicNameRuntime(name: string) {
  return one<ModelConfig>(
    "SELECT * FROM model_configs WHERE public_name = $1 AND deleted_at IS NULL",
    [name],
  );
}

export async function listModelsRuntime(includeDisabled = false) {
  return many<ModelConfig>(
    includeDisabled
      ? "SELECT * FROM model_configs WHERE deleted_at IS NULL ORDER BY id DESC"
      : "SELECT * FROM model_configs WHERE is_active = 1 AND deleted_at IS NULL ORDER BY public_name",
  );
}

export async function getAdminByUsernameRuntime(username: string) {
  return one<Admin>("SELECT * FROM admins WHERE username = $1", [username]);
}

export async function getAdminByIdRuntime(id: number) {
  return one<Admin>("SELECT * FROM admins WHERE id = $1", [id]);
}

export async function verifyAdminRuntime(username: string, password: string) {
  const admin = await getAdminByUsernameRuntime(username);
  if (!admin || !verifyPassword(password, admin.password_hash)) return null;
  return admin;
}

export async function createAdminRuntime(username: string, password: string) {
  await pgPool.query(
    "INSERT INTO admins (username, password_hash, created_at) VALUES ($1, $2, $3)",
    [username, hashPassword(password), nowIso()],
  );
}

export async function resetAdminRuntime(id: number, username: string, password: string) {
  await pgPool.query("UPDATE admins SET username = $1, password_hash = $2 WHERE id = $3", [
    username,
    hashPassword(password),
    id,
  ]);
}

export async function updateAdminProfileRuntime(input: {
  id: number;
  username: string;
  currentPassword: string;
  newPassword?: string;
}) {
  const admin = await getAdminByIdRuntime(input.id);
  if (!admin) throw new Error("管理员不存在");
  if (!verifyPassword(input.currentPassword, admin.password_hash)) {
    throw new Error("当前密码错误");
  }
  const nextUsername = input.username.trim();
  if (!nextUsername) throw new Error("管理员账号不能为空");
  await pgPool.query("UPDATE admins SET username = $1, password_hash = $2 WHERE id = $3", [
    nextUsername,
    input.newPassword ? hashPassword(input.newPassword) : admin.password_hash,
    input.id,
  ]);
}

export async function listAdminsRuntime() {
  return many<{ id: number; username: string; created_at: string }>(
    "SELECT id, username, created_at FROM admins ORDER BY id",
  );
}

export async function hasAdminsRuntime() {
  const row = await one<{ count: number }>("SELECT COUNT(*) AS count FROM admins");
  return Number(row?.count || 0) > 0;
}

export async function createAdminOperationLogRuntime(input: {
  adminId?: number;
  adminUsername?: string;
  action: string;
  targetType?: string;
  targetId?: number;
  details?: string;
  ip?: string;
}) {
  await pgPool.query(
    `INSERT INTO admin_operation_logs (
      admin_id, admin_username, action, target_type, target_id, details, ip, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.adminId ?? null,
      input.adminUsername || "unknown",
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      input.details ?? null,
      input.ip ?? null,
      nowIso(),
    ],
  );
}

export async function listAdminOperationLogsRuntime(limit = 100) {
  return many<AdminOperationLog>(
    "SELECT * FROM admin_operation_logs ORDER BY id DESC LIMIT $1",
    [limit],
  );
}

export async function listAnnouncementsRuntime(includeInactive = false) {
  return many<Announcement>(
    includeInactive
      ? "SELECT * FROM announcements ORDER BY id DESC"
      : "SELECT * FROM announcements WHERE is_active = 1 ORDER BY id DESC",
  );
}

export async function createAnnouncementRuntime(input: {
  title: string;
  content: string;
  isActive: boolean;
}) {
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title) throw new Error("公告标题不能为空");
  if (!content) throw new Error("公告内容不能为空");
  const now = nowIso();
  const row = await one<Announcement>(
    `INSERT INTO announcements (title, content, is_active, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)
     RETURNING *`,
    [title, content, input.isActive ? 1 : 0, now],
  );
  if (!row) throw new Error("创建公告失败");
  return row;
}

export async function setAnnouncementActiveRuntime(id: number, active: boolean) {
  await pgPool.query("UPDATE announcements SET is_active = $1, updated_at = $2 WHERE id = $3", [
    active ? 1 : 0,
    nowIso(),
    id,
  ]);
}

export async function deleteAnnouncementRuntime(id: number) {
  const result = await pgPool.query("DELETE FROM announcements WHERE id = $1", [id]);
  if (!result.rowCount) throw new Error("公告不存在");
}

export async function listClientFeedbackRuntime(limit = 100) {
  return many<ClientFeedback>(
    `SELECT client_feedback.*, customers.name AS customer_name
     FROM client_feedback
     JOIN customers ON customers.id = client_feedback.customer_id
     ORDER BY client_feedback.id DESC
     LIMIT $1`,
    [limit],
  );
}

export async function listClientFeedbackByCustomerRuntime(customerId: number, limit = 20) {
  return many<ClientFeedback>(
    `SELECT client_feedback.*, customers.name AS customer_name
     FROM client_feedback
     JOIN customers ON customers.id = client_feedback.customer_id
     WHERE client_feedback.customer_id = $1
     ORDER BY client_feedback.id DESC
     LIMIT $2`,
    [customerId, limit],
  );
}

export async function createClientFeedbackRuntime(input: {
  customerId: number;
  type: string;
  subject: string;
  content: string;
}) {
  const customer = await getCustomerRuntime(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const type = input.type.trim() || "general";
  const subject = input.subject.trim();
  const content = input.content.trim();
  if (!subject) throw new Error("反馈标题不能为空");
  if (!content) throw new Error("反馈内容不能为空");
  if (subject.length > 120) throw new Error("反馈标题最多 120 个字");
  if (content.length > 2000) throw new Error("反馈内容最多 2000 个字");
  const now = nowIso();
  const row = await one<ClientFeedback>(
    `INSERT INTO client_feedback (
       customer_id, type, subject, content, status, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, 'open', $5, $5)
     RETURNING *`,
    [input.customerId, type.slice(0, 40), subject, content, now],
  );
  if (!row) throw new Error("创建反馈失败");
  return row;
}

export async function setClientFeedbackStatusRuntime(id: number, status: string) {
  const nextStatus = status.trim() || "open";
  if (!["open", "completed", "closed"].includes(nextStatus)) {
    throw new Error("反馈状态不正确");
  }
  await pgPool.query(
    "UPDATE client_feedback SET status = $1, updated_at = $2 WHERE id = $3",
    [nextStatus, nowIso(), id],
  );
}

export async function deleteClientFeedbackByCustomerRuntime(id: number, customerId: number) {
  const result = await pgPool.query(
    "DELETE FROM client_feedback WHERE id = $1 AND customer_id = $2",
    [id, customerId],
  );
  if (!result.rowCount) throw new Error("反馈不存在或无权删除");
}

export async function getPaymentSettingsRuntime() {
  const existing = await one<PaymentSettings>("SELECT * FROM payment_settings WHERE id = 1");
  if (existing) return existing;
  const row = await one<PaymentSettings>(
    `INSERT INTO payment_settings (
       id, method, payee_name, account_info, qr_image_url, instructions,
       min_recharge_cents, is_active, updated_at
     ) VALUES (1, 'manual', '', '', '', $1, 0, 1, $2)
     ON CONFLICT (id) DO NOTHING
     RETURNING *`,
    ["请先按管理员提供的方式付款，再提交充值申请。管理员核对后会为你入账。", nowIso()],
  );
  return row ?? (await one<PaymentSettings>("SELECT * FROM payment_settings WHERE id = 1"))!;
}

export async function updatePaymentSettingsRuntime(input: {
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
  const row = await one<PaymentSettings>(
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
    [
      method,
      payeeName,
      accountInfo,
      qrImageUrl,
      instructions,
      minRechargeCents,
      input.isActive === false ? 0 : 1,
      now,
    ],
  );
  if (!row) throw new Error("保存支付设置失败");
  return row;
}

export async function updateChannelMonitorSettingsRuntime(input: {
  enabled: boolean;
  intervalMinutes: number;
}) {
  const intervalMinutes = Number(input.intervalMinutes || 5);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
    throw new Error("自动检测间隔必须是 1 到 1440 分钟之间的整数");
  }
  await getChannelMonitorSettingsRuntime();
  const row = await one<ChannelMonitorSettings>(
    `UPDATE channel_monitor_settings
     SET enabled = $1, interval_minutes = $2, updated_at = $3
     WHERE id = 1
     RETURNING *`,
    [input.enabled ? 1 : 0, intervalMinutes, nowIso()],
  );
  if (!row) throw new Error("保存渠道监控设置失败");
  return row;
}

export async function recordChannelMonitorRunRuntime(input: {
  total: number;
  succeeded: number;
  failed: number;
}) {
  const now = nowIso();
  await getChannelMonitorSettingsRuntime();
  await pgPool.query(
    `UPDATE channel_monitor_settings
     SET last_run_at = $1,
         last_total = $2,
         last_succeeded = $3,
         last_failed = $4,
         updated_at = $1
     WHERE id = 1`,
    [now, input.total, input.succeeded, input.failed],
  );
}

export async function listRechargeRequestsRuntime(limit = 100) {
  return many<RechargeRequest>(
    `SELECT recharge_requests.*, customers.name AS customer_name
     FROM recharge_requests
     JOIN customers ON customers.id = recharge_requests.customer_id
     ORDER BY recharge_requests.id DESC
     LIMIT $1`,
    [limit],
  );
}

export async function listRechargeRequestsByCustomerRuntime(customerId: number, limit = 50) {
  return many<RechargeRequest>(
    `SELECT recharge_requests.*, customers.name AS customer_name
     FROM recharge_requests
     JOIN customers ON customers.id = recharge_requests.customer_id
     WHERE recharge_requests.customer_id = $1
     ORDER BY recharge_requests.id DESC
     LIMIT $2`,
    [customerId, limit],
  );
}

export async function createRechargeRequestRuntime(input: {
  customerId: number;
  amount: string | number;
  note?: string;
}) {
  const customer = await getCustomerRuntime(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const amountCents = yuanToCents(input.amount);
  if (amountCents <= 0) throw new Error("充值申请金额必须大于 0");
  if (amountCents > 10_000_000) throw new Error("单次充值申请不能超过 100000 元");
  const paymentSettings = await getPaymentSettingsRuntime();
  if (paymentSettings.min_recharge_cents > 0 && amountCents < paymentSettings.min_recharge_cents) {
    throw new Error(`最低充值金额为 ¥${centsToYuan(paymentSettings.min_recharge_cents)}`);
  }
  const note = String(input.note || "").trim();
  if (note.length > 500) throw new Error("充值备注最多 500 个字");
  const now = nowIso();
  const row = await one<RechargeRequest>(
    `INSERT INTO recharge_requests (
       customer_id, amount_cents, note, status, created_at, updated_at
     ) VALUES ($1, $2, $3, 'pending', $4, $4)
     RETURNING *`,
    [input.customerId, amountCents, note || null, now],
  );
  if (!row) throw new Error("创建充值申请失败");
  return row;
}

export async function reviewRechargeRequestRuntime(input: {
  id: number;
  status: string;
  adminUsername?: string;
  adminNote?: string;
}) {
  const status = input.status.trim();
  if (!["approved", "rejected"].includes(status)) {
    throw new Error("充值申请状态不正确");
  }
  const adminNote = String(input.adminNote || "").trim();
  if (adminNote.length > 500) throw new Error("审核备注最多 500 个字");

  await inTransaction(async (client) => {
    const request = await one<RechargeRequest>(
      "SELECT * FROM recharge_requests WHERE id = $1 FOR UPDATE",
      [input.id],
      client,
    );
    if (!request) throw new Error("充值申请不存在");
    if (request.status !== "pending") throw new Error("充值申请已处理，不能重复审核");

    const now = nowIso();
    if (status === "approved") {
      const customer = await one<Customer>(
        "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
        [request.customer_id],
        client,
      );
      if (!customer) throw new Error("客户不存在");
      const nextBalance = customer.balance_cents + request.amount_cents;
      await client.query("UPDATE customers SET balance_cents = $1 WHERE id = $2", [
        nextBalance,
        request.customer_id,
      ]);
      await client.query(
        `INSERT INTO balance_ledger (
           customer_id, type, amount_cents, balance_after_cents, note, created_at
         ) VALUES ($1, 'recharge', $2, $3, $4, $5)`,
        [
          request.customer_id,
          request.amount_cents,
          nextBalance,
          `充值申请 #${request.id}${request.note ? `：${request.note}` : ""}`,
          now,
        ],
      );
    }

    await client.query(
      `UPDATE recharge_requests
       SET status = $1, admin_note = $2, reviewed_by = $3, reviewed_at = $4, updated_at = $4
       WHERE id = $5`,
      [status, adminNote || null, input.adminUsername || null, now, input.id],
    );
  });
}

export async function listCustomerGroupsRuntime() {
  return many<CustomerGroup>("SELECT * FROM customer_groups ORDER BY is_default DESC, id ASC");
}

export async function getCustomerGroupRuntime(id: number) {
  return one<CustomerGroup>("SELECT * FROM customer_groups WHERE id = $1", [id]);
}

export async function upsertCustomerGroupRuntime(input: {
  id?: number;
  name: string;
  priceMultiplier: string | number;
  isDefault: boolean;
}) {
  const name = normalizeCustomerGroupName(input.name);
  const priceMultiplierBps = normalizePriceMultiplierBps(input.priceMultiplier);
  const now = nowIso();

  return inTransaction(async (client) => {
    if (input.isDefault) {
      await client.query("UPDATE customer_groups SET is_default = 0");
    }

    let groupId = Number(input.id || 0);
    if (groupId) {
      const existing = await one<CustomerGroup>(
        "SELECT * FROM customer_groups WHERE id = $1",
        [groupId],
        client,
      );
      if (!existing) throw new Error("客户分组不存在");
      await client.query(
        `UPDATE customer_groups
         SET name = $1, price_multiplier_bps = $2, is_default = $3, updated_at = $4
         WHERE id = $5`,
        [name, priceMultiplierBps, input.isDefault ? 1 : 0, now, groupId],
      );
    } else {
      const row = await one<{ id: number }>(
        `INSERT INTO customer_groups (
           name, price_multiplier_bps, is_default, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $4)
         RETURNING id`,
        [name, priceMultiplierBps, input.isDefault ? 1 : 0, now],
        client,
      );
      if (!row) throw new Error("创建客户分组失败");
      groupId = row.id;
    }

    const defaultCount = await one<{ count: number }>(
      "SELECT COUNT(*) AS count FROM customer_groups WHERE is_default = 1",
      [],
      client,
    );
    if (!Number(defaultCount?.count || 0)) {
      await client.query("UPDATE customer_groups SET is_default = 1 WHERE id = $1", [groupId]);
    }

    const group = await one<CustomerGroup>(
      "SELECT * FROM customer_groups WHERE id = $1",
      [groupId],
      client,
    );
    if (!group) throw new Error("客户分组不存在");
    return group;
  });
}

export async function setCustomerGroupRuntime(customerId: number, groupId: number) {
  const customer = await getCustomerRuntime(customerId);
  if (!customer) throw new Error("客户不存在");
  const group = await getCustomerGroupRuntime(groupId);
  if (!group) throw new Error("客户分组不存在");
  await pgPool.query("UPDATE customers SET group_id = $1 WHERE id = $2", [groupId, customerId]);
}

export async function listCustomersRuntime() {
  return many<Customer>(`${customerSelectSql} ORDER BY customers.id DESC`);
}

export async function searchCustomersRuntime(query: string) {
  const text = query.trim();
  if (!text) return listCustomersRuntime();
  return many<Customer>(
    `${customerSelectSql}
     WHERE customers.name ILIKE $1 OR customers.login_username ILIKE $1
     ORDER BY customers.id DESC`,
    [`%${text}%`],
  );
}

export async function getCustomerRuntime(id: number) {
  return one<Customer>(`${customerSelectSql} WHERE customers.id = $1`, [id]);
}

export async function getCustomerByLoginUsernameRuntime(username: string) {
  return one<Customer>(`${customerSelectSql} WHERE customers.login_username = $1`, [username]);
}

export async function createCustomerRuntime(
  input:
    | string
    | {
        name: string;
        loginUsername?: string;
        loginPassword?: string;
        groupId?: number;
      },
) {
  const name = typeof input === "string" ? input : input.name;
  const loginUsername =
    typeof input === "string" ? null : normalizeCustomerLoginUsername(input.loginUsername);
  const loginPassword =
    typeof input === "string" ? null : normalizeCustomerPassword(input.loginPassword);
  const groupId = typeof input === "string" ? 1 : Number(input.groupId || 1);
  if (!(await getCustomerGroupRuntime(groupId))) throw new Error("客户分组不存在");
  if ((loginUsername && !loginPassword) || (!loginUsername && loginPassword)) {
    throw new Error("客户登录账号和密码需要同时填写");
  }
  const row = await one<{ id: number }>(
    `INSERT INTO customers (
       name, group_id, login_username, login_password_hash, login_frozen,
       balance_cents, frozen_cents, is_active, created_at
     ) VALUES ($1, $2, $3, $4, 0, 0, 0, 1, $5)
     RETURNING id`,
    [
      name,
      groupId,
      loginUsername,
      loginPassword ? hashPassword(loginPassword) : null,
      nowIso(),
    ],
  );
  if (!row) throw new Error("创建客户失败");
  return (await getCustomerRuntime(row.id))!;
}

export async function setCustomerLoginRuntime(input: {
  customerId: number;
  loginUsername: string;
  loginPassword: string;
}) {
  const customer = await getCustomerRuntime(input.customerId);
  if (!customer) throw new Error("客户不存在");
  const loginUsername = normalizeCustomerLoginUsername(input.loginUsername);
  const loginPassword = normalizeCustomerPassword(input.loginPassword);
  if (!loginUsername || !loginPassword) throw new Error("客户登录账号和密码不能为空");
  await pgPool.query(
    `UPDATE customers
     SET login_username = $1, login_password_hash = $2, login_frozen = 0
     WHERE id = $3`,
    [loginUsername, hashPassword(loginPassword), input.customerId],
  );
}

export async function setCustomerLoginFrozenRuntime(customerId: number, frozen: boolean) {
  const customer = await getCustomerRuntime(customerId);
  if (!customer) throw new Error("客户不存在");
  if (!customer.login_username || !customer.login_password_hash) {
    throw new Error("客户尚未开通登录账号");
  }
  await pgPool.query("UPDATE customers SET login_frozen = $1 WHERE id = $2", [
    frozen ? 1 : 0,
    customerId,
  ]);
}

export async function verifyCustomerLoginRuntime(username: string, password: string) {
  const customer = await getCustomerByLoginUsernameRuntime(username.trim());
  if (
    !customer ||
    !customer.login_password_hash ||
    !verifyPassword(password, customer.login_password_hash) ||
    customer.login_frozen ||
    !customer.is_active
  ) {
    return null;
  }
  await pgPool.query("UPDATE customers SET last_login_at = $1 WHERE id = $2", [
    nowIso(),
    customer.id,
  ]);
  return (await getCustomerRuntime(customer.id))!;
}

export async function updateCustomerPasswordRuntime(input: {
  customerId: number;
  currentPassword: string;
  newPassword: string;
}) {
  const customer = await getCustomerRuntime(input.customerId);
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
  await pgPool.query("UPDATE customers SET login_password_hash = $1 WHERE id = $2", [
    hashPassword(newPassword),
    input.customerId,
  ]);
}

export async function setCustomerActiveRuntime(id: number, active: boolean) {
  await pgPool.query("UPDATE customers SET is_active = $1 WHERE id = $2", [
    active ? 1 : 0,
    id,
  ]);
}

export async function addBalanceRuntime(
  customerId: number,
  yuan: string | number,
  note = "手动充值",
) {
  const cents = yuanToCents(yuan);
  if (cents <= 0) throw new Error("充值金额必须大于 0");

  await inTransaction(async (client) => {
    const customer = await one<Customer>(
      "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
      [customerId],
      client,
    );
    if (!customer) throw new Error("客户不存在");
    const nextBalance = customer.balance_cents + cents;
    await client.query("UPDATE customers SET balance_cents = $1 WHERE id = $2", [
      nextBalance,
      customerId,
    ]);
    await client.query(
      `INSERT INTO balance_ledger (
         customer_id, type, amount_cents, balance_after_cents, note, created_at
       ) VALUES ($1, 'recharge', $2, $3, $4, $5)`,
      [customerId, cents, nextBalance, note, nowIso()],
    );
  });
}

export async function createCustomerApiKeyRuntime(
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
  const customer = await getCustomerRuntime(customerId);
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
  const row = await one<{ id: number }>(
    `INSERT INTO api_keys (
       customer_id, name, key_hash, key_preview, encrypted_key,
       rate_limit_per_minute, daily_quota_cents, monthly_quota_cents,
       total_quota_cents, allowed_models, max_tokens_limit, is_active, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12)
     RETURNING id`,
    [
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
    ],
  );
  if (!row) throw new Error("创建 API Key 失败");
  return { id: row.id, apiKey, preview };
}

export async function getApiKeyUsageCentsRuntime(apiKeyId: number) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  return (
    (await one<{
      total_cents: number;
      today_cents: number;
      month_cents: number;
    }>(
      `SELECT
         COALESCE(SUM(cost_cents), 0) AS total_cents,
         COALESCE(SUM(CASE WHEN substring(created_at from 1 for 10) = $1 THEN cost_cents ELSE 0 END), 0) AS today_cents,
         COALESCE(SUM(CASE WHEN substring(created_at from 1 for 7) = $2 THEN cost_cents ELSE 0 END), 0) AS month_cents
       FROM call_logs
       WHERE api_key_id = $3 AND status = 'succeeded'`,
      [today, month, apiKeyId],
    )) ?? { total_cents: 0, today_cents: 0, month_cents: 0 }
  );
}

export async function listApiKeysRuntime(customerId?: number) {
  return many<ApiKeyRecord & { customer_name: string }>(
    `SELECT api_keys.*, customers.name AS customer_name
     FROM api_keys
     JOIN customers ON customers.id = api_keys.customer_id
     WHERE api_keys.deleted_at IS NULL
     ${customerId ? "AND api_keys.customer_id = $1" : ""}
     ORDER BY api_keys.id DESC`,
    customerId ? [customerId] : [],
  );
}

export async function listApiKeysForAdminRuntime(customerId?: number) {
  const keys = await listApiKeysRuntime(customerId);
  return Promise.all(
    keys.map(async (key) => ({
      ...key,
      full_key: decryptText(key.encrypted_key),
      usage_cents: await getApiKeyUsageCentsRuntime(key.id),
    })),
  );
}

export async function setApiKeyActiveRuntime(id: number, active: boolean) {
  await pgPool.query(
    "UPDATE api_keys SET is_active = $1 WHERE id = $2 AND deleted_at IS NULL",
    [active ? 1 : 0, id],
  );
}

export async function renameApiKeyRuntime(id: number, name: string) {
  const nextName = name.trim();
  if (!nextName) throw new Error("Key 名称不能为空");
  await pgPool.query("UPDATE api_keys SET name = $1 WHERE id = $2 AND deleted_at IS NULL", [
    nextName,
    id,
  ]);
}

export async function updateApiKeyRateLimitRuntime(id: number, limit: number) {
  if (!Number.isInteger(limit) || limit < 0 || limit > 100000) {
    throw new Error("限速必须是 0 到 100000 之间的整数");
  }
  await pgPool.query(
    "UPDATE api_keys SET rate_limit_per_minute = $1 WHERE id = $2 AND deleted_at IS NULL",
    [limit, id],
  );
}

export async function updateApiKeyLimitsRuntime(input: {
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
  await pgPool.query(
    `UPDATE api_keys
     SET daily_quota_cents = $1,
         monthly_quota_cents = $2,
         total_quota_cents = $3,
         allowed_models = $4,
         max_tokens_limit = $5
     WHERE id = $6 AND deleted_at IS NULL`,
    [
      normalizeQuotaCents(input.dailyQuotaYuan),
      normalizeQuotaCents(input.monthlyQuotaYuan),
      normalizeQuotaCents(input.totalQuotaYuan),
      normalizeModelList(input.allowedModels),
      maxTokensLimit,
      input.id,
    ],
  );
}

export async function updateApiKeyByCustomerRuntime(input: {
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
  const result = await pgPool.query(
    `UPDATE api_keys
     SET name = $1,
         rate_limit_per_minute = $2,
         daily_quota_cents = $3,
         monthly_quota_cents = $4,
         total_quota_cents = $5,
         allowed_models = $6,
         max_tokens_limit = $7
     WHERE id = $8 AND customer_id = $9 AND deleted_at IS NULL`,
    [
      name,
      rateLimitPerMinute,
      normalizeQuotaCents(input.dailyQuotaYuan),
      normalizeQuotaCents(input.monthlyQuotaYuan),
      normalizeQuotaCents(input.totalQuotaYuan),
      normalizeModelList(input.allowedModels),
      maxTokensLimit,
      input.id,
      input.customerId,
    ],
  );
  if (!result.rowCount) throw new Error("Key 不存在或无权编辑");
}

export async function deleteApiKeyRuntime(id: number) {
  await pgPool.query(
    "UPDATE api_keys SET is_active = 0, deleted_at = $1 WHERE id = $2 AND deleted_at IS NULL",
    [nowIso(), id],
  );
}

export async function deleteApiKeyByCustomerRuntime(id: number, customerId: number) {
  const result = await pgPool.query(
    `UPDATE api_keys
     SET is_active = 0, deleted_at = $1
     WHERE id = $2 AND customer_id = $3 AND deleted_at IS NULL`,
    [nowIso(), id, customerId],
  );
  if (!result.rowCount) throw new Error("Key 不存在或无权删除");
}

export async function listUpstreamChannelsRuntime(includeDeleted = false) {
  return many<UpstreamChannel>(
    includeDeleted
      ? "SELECT * FROM upstream_channels ORDER BY priority ASC, id ASC"
      : "SELECT * FROM upstream_channels WHERE deleted_at IS NULL ORDER BY priority ASC, id ASC",
  );
}

export async function listUpstreamChannelsForAdminRuntime(includeDeleted = false) {
  const channels = await listUpstreamChannelsRuntime(includeDeleted);
  return channels.map((channel) => ({
    ...channel,
    full_api_key: decryptText(channel.encrypted_api_key),
  }));
}

export async function getUpstreamChannelRuntime(id: number) {
  return one<UpstreamChannel>(
    "SELECT * FROM upstream_channels WHERE id = $1 AND deleted_at IS NULL",
    [id],
  );
}

export async function upsertUpstreamChannelRuntime(input: {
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
    const existing = await getUpstreamChannelRuntime(input.id);
    if (!existing) throw new Error("渠道不存在");
    await pgPool.query(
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
      [
        name,
        provider,
        protocol,
        baseUrl,
        apiKey ? encryptText(apiKey) : existing.encrypted_api_key,
        apiKey ? channelKeyPreview(apiKey) : existing.api_key_preview,
        models,
        priority,
        input.isActive ? 1 : 0,
        now,
        input.id,
      ],
    );
    return (await getUpstreamChannelRuntime(input.id))!;
  }

  if (!apiKey) throw new Error("新建渠道必须填写 API Key");
  const row = await one<{ id: number }>(
    `INSERT INTO upstream_channels (
       name, provider, protocol, base_url, encrypted_api_key, api_key_preview,
       models, priority, is_active, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING id`,
    [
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
    ],
  );
  if (!row) throw new Error("创建渠道失败");
  return (await getUpstreamChannelRuntime(row.id))!;
}

export async function setUpstreamChannelActiveRuntime(id: number, active: boolean) {
  await pgPool.query(
    `UPDATE upstream_channels
     SET is_active = $1, updated_at = $2
     WHERE id = $3 AND deleted_at IS NULL`,
    [active ? 1 : 0, nowIso(), id],
  );
}

export async function deleteUpstreamChannelRuntime(id: number) {
  const now = nowIso();
  await pgPool.query(
    `UPDATE upstream_channels
     SET deleted_at = $1, updated_at = $1
     WHERE id = $2 AND deleted_at IS NULL`,
    [now, id],
  );
}

export async function updateUpstreamChannelTestResultRuntime(input: {
  id: number;
  status: string;
  message: string;
}) {
  const now = nowIso();
  await pgPool.query(
    `UPDATE upstream_channels
     SET last_test_at = $1,
         last_test_status = $2,
         last_test_message = $3,
         updated_at = $1
     WHERE id = $4`,
    [now, input.status, input.message.slice(0, 1000), input.id],
  );
}

export async function deleteModelRuntime(id: number) {
  const model = await one<ModelConfig>(
    "SELECT * FROM model_configs WHERE id = $1 AND deleted_at IS NULL",
    [id],
  );
  if (!model) throw new Error("模型不存在");
  const callLogs = await one<{ n: number }>("SELECT COUNT(*) AS n FROM call_logs WHERE model_id = $1", [
    id,
  ]);
  const reservations = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM reservations WHERE model_id = $1",
    [id],
  );
  if (Number(callLogs?.n || 0) > 0 || Number(reservations?.n || 0) > 0) {
    const now = nowIso();
    await pgPool.query(
      "UPDATE model_configs SET is_active = 0, deleted_at = $1, updated_at = $1 WHERE id = $2",
      [now, id],
    );
    return { model, mode: "soft" as const };
  }
  await pgPool.query("DELETE FROM model_configs WHERE id = $1", [id]);
  return { model, mode: "hard" as const };
}

export async function upsertModelRuntime(input: {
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
  const existing = await getModelByPublicNameRuntime(input.publicName);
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
    await pgPool.query(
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
      [...values, input.publicName],
    );
    return;
  }

  await pgPool.query(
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
    [input.publicName, ...values],
  );
}

export async function listCallLogsRuntime(limit = 100, startDate?: string, endDate?: string) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (startDate) {
    params.push(`${startDate}T00:00:00.000Z`);
    where.push(`call_logs.created_at >= $${params.length}`);
  }
  if (endDate) {
    params.push(`${endDate}T23:59:59.999Z`);
    where.push(`call_logs.created_at <= $${params.length}`);
  }
  params.push(limit);
  return many<Record<string, unknown>>(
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
     LIMIT $${params.length}`,
    params,
  );
}

export async function listCallLogsByCustomerRuntime(customerId: number, limit = 100) {
  return many<Record<string, unknown>>(
    `SELECT
       call_logs.*,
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
    [customerId, limit],
  );
}

export async function listLedgerRuntime(
  customerId?: number,
  limit = 100,
  startDate?: string,
  endDate?: string,
) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (customerId) {
    params.push(customerId);
    where.push(`balance_ledger.customer_id = $${params.length}`);
  }
  if (startDate) {
    params.push(`${startDate}T00:00:00.000Z`);
    where.push(`balance_ledger.created_at >= $${params.length}`);
  }
  if (endDate) {
    params.push(`${endDate}T23:59:59.999Z`);
    where.push(`balance_ledger.created_at <= $${params.length}`);
  }
  params.push(limit);
  return many<Record<string, unknown>>(
    `SELECT balance_ledger.*, customers.name AS customer_name
     FROM balance_ledger
     JOIN customers ON customers.id = balance_ledger.customer_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY balance_ledger.id DESC
     LIMIT $${params.length}`,
    params,
  );
}

export async function getDashboardStatsRuntime() {
  const customers = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS total_customers,
       COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_customers,
       COALESCE(SUM(balance_cents), 0) AS total_balance_cents,
       COALESCE(SUM(frozen_cents), 0) AS total_frozen_cents
     FROM customers`,
  );
  const keys = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS total_keys,
       COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_keys
     FROM api_keys`,
  );
  const models = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS total_models,
       COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_models
     FROM model_configs`,
  );
  const calls = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS total_calls,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_calls,
       COALESCE(SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_calls,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COALESCE(SUM(cost_cents), 0) AS total_revenue_cents
     FROM call_logs`,
  );
  const cost = await one<Record<string, number>>(
    `SELECT
       COALESCE(SUM(
         CASE WHEN call_logs.status = 'succeeded' THEN
           ${upstreamCostSql}
         ELSE 0 END
       ), 0) AS total_cost_micro_cents
     FROM call_logs
     JOIN model_configs ON model_configs.id = call_logs.model_id`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const todayCalls = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS today_calls,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS today_succeeded_calls,
       COALESCE(SUM(total_tokens), 0) AS today_tokens,
       COALESCE(SUM(cost_cents), 0) AS today_revenue_cents
     FROM call_logs
     WHERE substring(created_at from 1 for 10) = $1`,
    [today],
  );
  const todayCost = await one<Record<string, number>>(
    `SELECT
       COALESCE(SUM(
         CASE WHEN call_logs.status = 'succeeded' THEN
           ${upstreamCostSql}
         ELSE 0 END
       ), 0) AS today_cost_micro_cents
     FROM call_logs
     JOIN model_configs ON model_configs.id = call_logs.model_id
     WHERE substring(call_logs.created_at from 1 for 10) = $1`,
    [today],
  );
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

export async function getCustomerSummaryRuntime(customerId: number) {
  const customer = await getCustomerRuntime(customerId);
  if (!customer) return null;
  const usage = await one<Record<string, number>>(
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
     WHERE customer_id = $1`,
    [customerId],
  );
  const finance = await one<Record<string, number>>(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'recharge' THEN amount_cents ELSE 0 END), 0) AS total_recharge_cents
     FROM balance_ledger
     WHERE customer_id = $1`,
    [customerId],
  );
  const keyStats = await one<Record<string, number>>(
    `SELECT
       COUNT(*) AS total_keys,
       COALESCE(SUM(CASE WHEN is_active = 1 AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS active_keys
     FROM api_keys
     WHERE customer_id = $1 AND deleted_at IS NULL`,
    [customerId],
  );
  return { customer, usage: usage ?? {}, finance: finance ?? {}, keyStats: keyStats ?? {} };
}

export async function getCustomerUsageStatsRuntime(
  customerQuery = "",
  startDate?: string,
  endDate?: string,
) {
  const join = callLogDateJoin(startDate, endDate);
  const where: string[] = [];
  const params: SqlValue[] = [...join.params];
  const text = customerQuery.trim();
  if (text) {
    params.push(`%${text}%`);
    where.push(`customers.name ILIKE $${params.length}`);
  }
  return many<Record<string, unknown>>(
    `SELECT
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
     ORDER BY revenue_cents DESC, total_calls DESC, customers.id DESC`,
    params,
  );
}

export async function getModelUsageStatsRuntime() {
  return many<Record<string, unknown>>(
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
  );
}

export async function authenticateApiKeyRuntime(rawKey: string): Promise<AuthContext | null> {
  const keyHash = hashApiKey(rawKey);
  const row = await one<
    ApiKeyRecord &
      Customer & {
        customer_id: number;
        id: number;
        api_key_id: number;
        customer_is_active: number;
        customer_created_at: string;
      }
  >(
    `SELECT
       api_keys.id AS api_key_id,
       api_keys.*,
       customers.id AS id,
       customers.name,
       customers.group_id,
       customer_groups.name AS group_name,
       customer_groups.price_multiplier_bps,
       customers.login_username,
       customers.login_password_hash,
       customers.login_frozen,
       customers.last_login_at,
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
    [keyHash],
  );
  if (!row) return null;

  await pgPool.query("UPDATE api_keys SET last_used_at = $1 WHERE id = $2", [
    nowIso(),
    row.api_key_id,
  ]);

  return {
    apiKey: {
      id: row.api_key_id,
      customer_id: row.customer_id,
      name: row.name,
      key_hash: row.key_hash,
      key_preview: row.key_preview,
      encrypted_key: row.encrypted_key,
      rate_limit_per_minute: row.rate_limit_per_minute,
      daily_quota_cents: row.daily_quota_cents,
      monthly_quota_cents: row.monthly_quota_cents,
      total_quota_cents: row.total_quota_cents,
      allowed_models: row.allowed_models,
      max_tokens_limit: row.max_tokens_limit,
      is_active: row.is_active,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      deleted_at: row.deleted_at,
    },
    customer: {
      id: row.id,
      name: row.name,
      group_id: row.group_id,
      group_name: row.group_name,
      price_multiplier_bps: row.price_multiplier_bps,
      login_username: row.login_username,
      login_password_hash: row.login_password_hash,
      login_frozen: row.login_frozen,
      last_login_at: row.last_login_at,
      balance_cents: row.balance_cents,
      frozen_cents: row.frozen_cents,
      is_active: Number(row.customer_is_active),
      created_at: row.customer_created_at,
    },
  };
}

export async function listActiveUpstreamChannelsForModelRuntime(model: ModelConfig, protocol = "openai-compatible") {
  const now = nowIso();
  const rows = await many<UpstreamChannel>(
    `SELECT *
     FROM upstream_channels
     WHERE is_active = 1
       AND deleted_at IS NULL
       AND provider = $1
       AND protocol = $2
       AND (cooldown_until IS NULL OR cooldown_until <= $3)
     ORDER BY priority ASC, total_requests ASC, total_failures ASC, id ASC`,
    [model.provider, protocol, now],
  );
  return rows.filter((channel) => {
    if (!channel.models) return true;
    return channel.models
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .includes(model.public_name);
  });
}

export function getUpstreamChannelApiKeyRuntime(channel: UpstreamChannel) {
  return decryptText(channel.encrypted_api_key);
}

export async function reserveBalanceRuntime(input: {
  customerId: number;
  apiKeyId: number;
  model: ModelConfig;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
}) {
  return inTransaction(async (client) => {
    const customer = await one<Customer>(
      "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
      [input.customerId],
      client,
    );
    if (!customer) throw new Error("客户不存在");
    if (!customer.is_active) throw new Error("客户已禁用");
    const priceMultiplierBps = await customerPriceMultiplierBps(customer, client);

    const estimatedMicroCents = costMicroCents(
      input.estimatedPromptTokens,
      input.estimatedCompletionTokens,
      input.model.input_price_micro_cents_per_million,
      input.model.output_price_micro_cents_per_million,
    );
    const reservedCents = microCentsToBillableCents(
      Math.ceil((estimatedMicroCents * priceMultiplierBps) / 10000),
    );
    if (customer.balance_cents < reservedCents) {
      throw new Error(
        `余额不足：需要预扣 ¥${centsToYuan(reservedCents)}，当前可用 ¥${centsToYuan(customer.balance_cents)}`,
      );
    }

    const nextBalance = customer.balance_cents - reservedCents;
    const nextFrozen = customer.frozen_cents + reservedCents;
    await client.query(
      "UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
      [nextBalance, nextFrozen, input.customerId],
    );

    const reservation = await one<Reservation>(
      `INSERT INTO reservations (
         customer_id, api_key_id, model_id, status,
         estimated_prompt_tokens, estimated_completion_tokens,
         reserved_cents, created_at
       ) VALUES ($1, $2, $3, 'reserved', $4, $5, $6, $7)
       RETURNING *`,
      [
        input.customerId,
        input.apiKeyId,
        input.model.id,
        input.estimatedPromptTokens,
        input.estimatedCompletionTokens,
        reservedCents,
        nowIso(),
      ],
      client,
    );
    if (!reservation) throw new Error("创建预扣记录失败");

    await client.query(
      `INSERT INTO balance_ledger (
         customer_id, type, amount_cents, balance_after_cents,
         reservation_id, note, created_at
       ) VALUES ($1, 'reserve', $2, $3, $4, $5, $6)`,
      [
        input.customerId,
        -reservedCents,
        nextBalance,
        reservation.id,
        `预扣 ${input.model.public_name}`,
        nowIso(),
      ],
    );

    return reservation;
  });
}

export async function settleReservationRuntime(input: {
  reservationId: number;
  promptTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  completionTokens: number;
  model: ModelConfig;
}) {
  return inTransaction(async (client) => {
    const reservation = await one<Reservation>(
      "SELECT * FROM reservations WHERE id = $1 FOR UPDATE",
      [input.reservationId],
      client,
    );
    if (!reservation || reservation.status !== "reserved") {
      return reservation?.actual_cents ?? 0;
    }
    const customer = await one<Customer>(
      "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
      [reservation.customer_id],
      client,
    );
    if (!customer) throw new Error("客户不存在");
    const priceMultiplierBps = await customerPriceMultiplierBps(customer, client);

    const promptCacheHitTokens = Math.max(0, input.promptCacheHitTokens ?? 0);
    const promptCacheMissTokens = Math.max(
      0,
      input.promptCacheMissTokens ?? input.promptTokens - promptCacheHitTokens,
    );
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
        Math.ceil((actualMicroCents * priceMultiplierBps) / 10000),
      ),
    );
    const refundCents = reservation.reserved_cents - actualCents;
    const nextBalance = customer.balance_cents + refundCents;
    const nextFrozen = Math.max(0, customer.frozen_cents - reservation.reserved_cents);

    await client.query(
      "UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
      [nextBalance, nextFrozen, customer.id],
    );
    await client.query(
      `UPDATE reservations
       SET status = 'settled',
           actual_prompt_tokens = $1,
           actual_completion_tokens = $2,
           actual_cents = $3,
           settled_at = $4
       WHERE id = $5`,
      [input.promptTokens, input.completionTokens, actualCents, nowIso(), reservation.id],
    );
    if (refundCents > 0) {
      await client.query(
        `INSERT INTO balance_ledger (
           customer_id, type, amount_cents, balance_after_cents,
           reservation_id, note, created_at
         ) VALUES ($1, 'refund', $2, $3, $4, $5, $6)`,
        [
          reservation.customer_id,
          refundCents,
          nextBalance,
          reservation.id,
          "按实际 token 退回预扣差额",
          nowIso(),
        ],
      );
    }
    return actualCents;
  });
}

export async function releaseReservationRuntime(reservationId: number, note = "请求失败，释放预扣") {
  await inTransaction(async (client) => {
    const reservation = await one<Reservation>(
      "SELECT * FROM reservations WHERE id = $1 FOR UPDATE",
      [reservationId],
      client,
    );
    if (!reservation || reservation.status !== "reserved") return;
    const customer = await one<Customer>(
      "SELECT * FROM customers WHERE id = $1 FOR UPDATE",
      [reservation.customer_id],
      client,
    );
    if (!customer) throw new Error("客户不存在");
    const nextBalance = customer.balance_cents + reservation.reserved_cents;
    const nextFrozen = Math.max(0, customer.frozen_cents - reservation.reserved_cents);
    await client.query(
      "UPDATE customers SET balance_cents = $1, frozen_cents = $2 WHERE id = $3",
      [nextBalance, nextFrozen, customer.id],
    );
    await client.query(
      "UPDATE reservations SET status = 'released', settled_at = $1 WHERE id = $2",
      [nowIso(), reservation.id],
    );
    await client.query(
      `INSERT INTO balance_ledger (
         customer_id, type, amount_cents, balance_after_cents,
         reservation_id, note, created_at
       ) VALUES ($1, 'release', $2, $3, $4, $5, $6)`,
      [customer.id, reservation.reserved_cents, nextBalance, reservation.id, note, nowIso()],
    );
  });
}

export async function cleanupStuckReservationsRuntime(maxAgeMinutes = config.stuckReservationMinutes) {
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000).toISOString();
  const reservations = await many<Reservation>(
    "SELECT * FROM reservations WHERE status = 'reserved' AND created_at < $1 ORDER BY id LIMIT 100",
    [cutoff],
  );
  for (const reservation of reservations) {
    await releaseReservationRuntime(reservation.id, "超时未结算，自动释放预扣");
  }
  return reservations.length;
}

export async function createCallLogRuntime(input: {
  customerId: number;
  apiKeyId: number;
  modelId: number;
  reservationId?: number;
  requestId?: string;
  stream: boolean;
  status: string;
  httpStatus?: number;
}) {
  const row = await one<{ id: number }>(
    `INSERT INTO call_logs (
       customer_id, api_key_id, model_id, reservation_id, request_id,
       stream, status, http_status, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      input.customerId,
      input.apiKeyId,
      input.modelId,
      input.reservationId ?? null,
      input.requestId ?? null,
      input.stream ? 1 : 0,
      input.status,
      input.httpStatus ?? null,
      nowIso(),
    ],
  );
  return Number(row?.id || 0);
}

export async function finishCallLogRuntime(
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
  await pgPool.query(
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
    [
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
    ],
  );
}

export async function recordUpstreamChannelSuccessRuntime(id: number, latencyMs?: number) {
  await pgPool.query(
    `UPDATE upstream_channels
     SET last_test_at = $1,
         last_test_status = 'succeeded',
         last_test_message = '请求成功',
         consecutive_failures = 0,
         cooldown_until = NULL,
         total_requests = total_requests + 1,
         last_latency_ms = COALESCE($2, last_latency_ms),
         avg_latency_ms = CASE
           WHEN $2::INTEGER IS NULL THEN avg_latency_ms
           WHEN avg_latency_ms <= 0 THEN $2::INTEGER
           ELSE ((avg_latency_ms * 9 + $2::INTEGER) / 10)::INTEGER
         END,
         updated_at = $1
     WHERE id = $3`,
    [nowIso(), latencyMs ?? null, id],
  );
}

export async function recordUpstreamChannelFailureRuntime(input: {
  id: number;
  message: string;
  cooldownMinutes: number;
  timeout?: boolean;
  latencyMs?: number;
}) {
  const now = new Date();
  const cooldownUntil = new Date(now.getTime() + input.cooldownMinutes * 60_000).toISOString();
  await pgPool.query(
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
    [now.toISOString(), input.message, cooldownUntil, input.timeout ? 1 : 0, input.latencyMs ?? null, input.id],
  );
}

export async function validateApiKeyRequestLimitsRuntime(input: {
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
    throw new Error(`该 API Key 不允许调用模型：${input.model.public_name}`);
  }
  if (
    input.apiKey.max_tokens_limit > 0 &&
    input.estimatedCompletionTokens > input.apiKey.max_tokens_limit
  ) {
    throw new Error(`max_tokens 超过该 API Key 上限：${input.apiKey.max_tokens_limit}`);
  }
  const estimatedMicroCents = costMicroCents(
    input.estimatedPromptTokens,
    input.estimatedCompletionTokens,
    input.model.input_price_micro_cents_per_million,
    input.model.output_price_micro_cents_per_million,
  );
  const estimatedCents = microCentsToBillableCents(
    Math.ceil((estimatedMicroCents * (input.customer.price_multiplier_bps ?? 10000)) / 10000),
  );
  const usage = await getApiKeyUsageCentsRuntime(input.apiKey.id);
  const checks = [
    { name: "每日额度", limit: input.apiKey.daily_quota_cents, used: usage.today_cents },
    { name: "每月额度", limit: input.apiKey.monthly_quota_cents, used: usage.month_cents },
    { name: "总额度", limit: input.apiKey.total_quota_cents, used: usage.total_cents },
  ];
  for (const check of checks) {
    if (check.limit > 0 && check.used + estimatedCents > check.limit) {
      throw new Error(
        `${check.name}不足：剩余 ¥${centsToYuan(Math.max(0, check.limit - check.used))}，本次预计需要 ¥${centsToYuan(estimatedCents)}`,
      );
    }
  }
}

export async function getChannelMonitorSettingsRuntime() {
  const existing = await one<ChannelMonitorSettings>(
    "SELECT * FROM channel_monitor_settings WHERE id = 1",
  );
  if (existing) return existing;
  const now = nowIso();
  const created = await one<ChannelMonitorSettings>(
    `INSERT INTO channel_monitor_settings (
       id, enabled, interval_minutes, last_total, last_succeeded,
       last_failed, updated_at
     ) VALUES (1, 0, 5, 0, 0, 0, $1)
     RETURNING *`,
    [now],
  );
  if (!created) throw new Error("创建渠道监控设置失败");
  return created;
}

export const addBalance = addBalanceRuntime;
export const createAdmin = createAdminRuntime;
export const createAdminOperationLog = createAdminOperationLogRuntime;
export const createAnnouncement = createAnnouncementRuntime;
export const createClientFeedback = createClientFeedbackRuntime;
export const createCustomer = createCustomerRuntime;
export const createCustomerApiKey = createCustomerApiKeyRuntime;
export const createRechargeRequest = createRechargeRequestRuntime;
export const deleteAnnouncement = deleteAnnouncementRuntime;
export const deleteApiKey = deleteApiKeyRuntime;
export const deleteApiKeyByCustomer = deleteApiKeyByCustomerRuntime;
export const deleteClientFeedbackByCustomer = deleteClientFeedbackByCustomerRuntime;
export const deleteModel = deleteModelRuntime;
export const deleteUpstreamChannel = deleteUpstreamChannelRuntime;
export const getChannelMonitorSettings = getChannelMonitorSettingsRuntime;
export const getCustomer = getCustomerRuntime;
export const getCustomerSummary = getCustomerSummaryRuntime;
export const getCustomerUsageStats = getCustomerUsageStatsRuntime;
export const getDashboardStats = getDashboardStatsRuntime;
export const getModelUsageStats = getModelUsageStatsRuntime;
export const getPaymentSettings = getPaymentSettingsRuntime;
export const getUpstreamChannel = getUpstreamChannelRuntime;
export const getUpstreamChannelApiKey = getUpstreamChannelApiKeyRuntime;
export const hasAdmins = hasAdminsRuntime;
export const listAdminOperationLogs = listAdminOperationLogsRuntime;
export const listAdmins = listAdminsRuntime;
export const listAnnouncements = listAnnouncementsRuntime;
export const listApiKeys = listApiKeysRuntime;
export const listApiKeysForAdmin = listApiKeysForAdminRuntime;
export const listCallLogs = listCallLogsRuntime;
export const listCallLogsByCustomer = listCallLogsByCustomerRuntime;
export const listClientFeedback = listClientFeedbackRuntime;
export const listClientFeedbackByCustomer = listClientFeedbackByCustomerRuntime;
export const listCustomerGroups = listCustomerGroupsRuntime;
export const listCustomers = listCustomersRuntime;
export const listLedger = listLedgerRuntime;
export const listModels = listModelsRuntime;
export const listRechargeRequests = listRechargeRequestsRuntime;
export const listRechargeRequestsByCustomer = listRechargeRequestsByCustomerRuntime;
export const listUpstreamChannels = listUpstreamChannelsRuntime;
export const listUpstreamChannelsForAdmin = listUpstreamChannelsForAdminRuntime;
export const recordChannelMonitorRun = recordChannelMonitorRunRuntime;
export const recordUpstreamChannelFailure = recordUpstreamChannelFailureRuntime;
export const recordUpstreamChannelSuccess = recordUpstreamChannelSuccessRuntime;
export const renameApiKey = renameApiKeyRuntime;
export const resetAdmin = resetAdminRuntime;
export const reviewRechargeRequest = reviewRechargeRequestRuntime;
export const searchCustomers = searchCustomersRuntime;
export const setAnnouncementActive = setAnnouncementActiveRuntime;
export const setApiKeyActive = setApiKeyActiveRuntime;
export const setClientFeedbackStatus = setClientFeedbackStatusRuntime;
export const setCustomerActive = setCustomerActiveRuntime;
export const setCustomerGroup = setCustomerGroupRuntime;
export const setCustomerLogin = setCustomerLoginRuntime;
export const setCustomerLoginFrozen = setCustomerLoginFrozenRuntime;
export const setUpstreamChannelActive = setUpstreamChannelActiveRuntime;
export const updateAdminProfile = updateAdminProfileRuntime;
export const updateApiKeyByCustomer = updateApiKeyByCustomerRuntime;
export const updateApiKeyLimits = updateApiKeyLimitsRuntime;
export const updateApiKeyRateLimit = updateApiKeyRateLimitRuntime;
export const updateChannelMonitorSettings = updateChannelMonitorSettingsRuntime;
export const updateCustomerPassword = updateCustomerPasswordRuntime;
export const updatePaymentSettings = updatePaymentSettingsRuntime;
export const updateUpstreamChannelTestResult = updateUpstreamChannelTestResultRuntime;
export const upsertCustomerGroup = upsertCustomerGroupRuntime;
export const upsertModel = upsertModelRuntime;
export const upsertUpstreamChannel = upsertUpstreamChannelRuntime;
export const verifyAdmin = verifyAdminRuntime;
export const verifyCustomerLogin = verifyCustomerLoginRuntime;
