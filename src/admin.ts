import type { Request, Response } from "express";
import {
  addBalance,
  createAdminOperationLog,
  createAnnouncement,
  createCustomer,
  createCustomerApiKey,
  listCustomerGroups,
  deleteAnnouncement,
  deleteApiKey,
  deleteModel,
  getCustomerSummary,
  getCustomerUsageStats,
  getDashboardStats,
  getModelUsageStats,
  getCustomer,
  getPaymentSettings,
  getChannelMonitorSettings,
  hasAdmins,
  listApiKeys,
  listApiKeysForAdmin,
  listCallLogsByCustomer,
  listCallLogs,
  listCustomers,
  listAdminOperationLogs,
  listAnnouncements,
  listLedger,
  listModels,
  listClientFeedback,
  listRechargeRequests,
  listUpstreamChannelsForAdmin,
  renameApiKey,
  reviewRechargeRequest,
  searchCustomers,
  setCustomerLogin,
  setCustomerLoginFrozen,
  setCustomerGroup,
  setApiKeyActive,
  setAnnouncementActive,
  setClientFeedbackStatus,
  setCustomerActive,
  setUpstreamChannelActive,
  deleteUpstreamChannel,
  getUpstreamChannel,
  updateApiKeyLimits,
  updateApiKeyRateLimit,
  updateAdminProfile,
  updateChannelMonitorSettings,
  updatePaymentSettings,
  upsertCustomerGroup,
  upsertModel,
  upsertUpstreamChannel,
  verifyAdmin,
} from "./runtime-db.js";
import { testAllActiveUpstreamChannels, testUpstreamChannel } from "./channel-monitor.js";
import { config, getSecurityWarnings } from "./config.js";
import { redis } from "./redis-client.js";
import { centsToYuan, microCentsToYuan } from "./utils.js";

type Session = {
  adminId?: number;
  username?: string;
};

export function getSession(req: Request) {
  return (req as Request & { session?: Session }).session || {};
}

function getClientIp(req: Request) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0]?.trim() || req.ip;
  }
  return req.ip;
}

function normalizeIp(ip: string | undefined) {
  return String(ip || "").replace(/^::ffff:/, "");
}

export function requireAdminIp(req: Request, res: Response, next: () => void) {
  if (!config.adminAllowedIps.length) {
    next();
    return;
  }
  const ip = normalizeIp(getClientIp(req));
  const allowed = config.adminAllowedIps.map(normalizeIp);
  if (!allowed.includes(ip)) {
    res.status(403).json({ error: `当前 IP 不允许访问后台：${ip}` });
    return;
  }
  next();
}

function writeAdminLog(
  req: Request,
  input: {
    action: string;
    targetType?: string;
    targetId?: number;
    details?: string;
  },
) {
  const session = getSession(req);
  void createAdminOperationLog({
    adminId: session.adminId,
    adminUsername: session.username,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    details: input.details,
    ip: getClientIp(req),
  }).catch((error) => {
    console.error(`Admin operation log failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

function microCentsToProfitYuan(revenueCents: number, costMicroCents: number) {
  return (revenueCents / 100 - costMicroCents / 1_000_000).toFixed(6);
}

function profitRatePercent(revenueCents: number, costMicroCents: number) {
  if (revenueCents <= 0) return null;
  const revenueYuan = revenueCents / 100;
  const profitYuan = revenueYuan - costMicroCents / 1_000_000;
  return ((profitYuan / revenueYuan) * 100).toFixed(2);
}

function mapFinanceRow<T extends Record<string, unknown>>(row: T) {
  const revenueCents = Number(row.revenue_cents || 0);
  const costMicroCents = Number(row.cost_micro_cents || 0);
  return {
    ...row,
    revenue_yuan: centsToYuan(revenueCents),
    cost_yuan: microCentsToYuan(costMicroCents),
    profit_yuan: microCentsToProfitYuan(revenueCents, costMicroCents),
    profit_rate_percent: profitRatePercent(revenueCents, costMicroCents),
  };
}

export function requireAdmin(req: Request, res: Response, next: () => void) {
  const session = getSession(req);
  if (!session.adminId) {
    res.status(401).json({ error: "未登录管理员后台" });
    return;
  }
  next();
}

export async function loginHandler(req: Request, res: Response) {
  const { username, password } = req.body || {};
  if (!username || !password) {
    res.status(400).json({ error: "请输入用户名和密码" });
    return;
  }

  const loginKey = `${normalizeIp(getClientIp(req))}:${String(username)}`;
  const redisLoginKey = `admin-login:${loginKey}`;
  const failures = Number(await redis.get(redisLoginKey) || 0);
  const ttlSeconds = await redis.ttl(redisLoginKey);
  if (failures >= config.adminLoginMaxFailures && ttlSeconds > 0) {
    const seconds = Math.max(1, ttlSeconds);
    res.status(429).json({ error: `登录失败次数过多，请 ${seconds} 秒后再试` });
    return;
  }

  const admin = await verifyAdmin(String(username), String(password));
  if (!admin) {
    const nextFailures = await redis.incr(redisLoginKey);
    const ttl = nextFailures >= config.adminLoginMaxFailures
      ? config.adminLoginLockMinutes * 60
      : config.adminLoginLockMinutes * 60;
    await redis.expire(redisLoginKey, ttl);
    res.status(401).json({ error: "用户名或密码错误" });
    return;
  }

  await redis.del(redisLoginKey);
  const reqWithSession = req as Request & { session?: Session };
  reqWithSession.session = { adminId: admin.id, username: admin.username };
  writeAdminLog(req, { action: "login", targetType: "admin", targetId: admin.id });
  res.json({ ok: true, username: admin.username });
}

export function logoutHandler(req: Request, res: Response) {
  writeAdminLog(req, { action: "logout", targetType: "admin" });
  const reqWithSession = req as Request & { session?: Session };
  reqWithSession.session = {};
  res.json({ ok: true });
}

export async function meHandler(req: Request, res: Response) {
  const session = getSession(req);
  res.json({
    loggedIn: Boolean(session.adminId),
    adminId: session.adminId || null,
    username: session.username || null,
    hasAdmins: await hasAdmins(),
    securityWarnings: getSecurityWarnings(),
  });
}

function readDateFilter(req: Request) {
  const startDate = String(req.query.startDate || "").trim();
  const endDate = String(req.query.endDate || "").trim();
  const valid = /^\d{4}-\d{2}-\d{2}$/;
  return {
    startDate: valid.test(startDate) ? startDate : undefined,
    endDate: valid.test(endDate) ? endDate : undefined,
  };
}

export async function dashboardHandler(req: Request, res: Response) {
  const customerQuery = String(req.query.customerQuery || "").trim();
  const { startDate, endDate } = readDateFilter(req);
  const [
    customers,
    models,
    keys,
    logs,
    ledger,
    stats,
    modelStats,
    customerStats,
    operationLogs,
    channels,
    announcements,
    feedback,
    rechargeRequests,
    paymentSettings,
    channelMonitorSettings,
    customerGroups,
  ] = await Promise.all([
    searchCustomers(customerQuery),
    listModels(true),
    listApiKeysForAdmin(),
    listCallLogs(50, startDate, endDate),
    listLedger(undefined, 50, startDate, endDate),
    getDashboardStats(),
    getModelUsageStats(),
    getCustomerUsageStats(customerQuery, startDate, endDate),
    listAdminOperationLogs(80),
    listUpstreamChannelsForAdmin(),
    listAnnouncements(true),
    listClientFeedback(100),
    listRechargeRequests(100),
    getPaymentSettings(),
    getChannelMonitorSettings(),
    listCustomerGroups(),
  ]);

  res.json({
    stats: {
      ...stats,
      total_balance_yuan: centsToYuan(stats.total_balance_cents),
      total_frozen_yuan: centsToYuan(stats.total_frozen_cents),
      total_revenue_yuan: centsToYuan(stats.total_revenue_cents),
      total_cost_yuan: microCentsToYuan(stats.total_cost_micro_cents || 0),
      total_profit_yuan: microCentsToProfitYuan(
        stats.total_revenue_cents,
        stats.total_cost_micro_cents || 0,
      ),
      today_revenue_yuan: centsToYuan(stats.today_revenue_cents),
      today_cost_yuan: microCentsToYuan(stats.today_cost_micro_cents || 0),
      today_profit_yuan: microCentsToProfitYuan(
        stats.today_revenue_cents,
        stats.today_cost_micro_cents || 0,
      ),
    },
    customers: customers.map((customer) => ({
      ...customer,
      balance_yuan: centsToYuan(customer.balance_cents),
      frozen_yuan: centsToYuan(customer.frozen_cents),
    })),
    models: models.map((model) => ({
      ...model,
      cache_hit_input_price_yuan_per_million: microCentsToYuan(
        model.cache_hit_input_price_micro_cents_per_million,
      ),
      input_price_yuan_per_million: microCentsToYuan(
        model.input_price_micro_cents_per_million,
      ),
      output_price_yuan_per_million: microCentsToYuan(
        model.output_price_micro_cents_per_million,
      ),
      upstream_cache_hit_input_cost_yuan_per_million: microCentsToYuan(
        model.upstream_cache_hit_input_cost_micro_cents_per_million,
      ),
      upstream_input_cost_yuan_per_million: microCentsToYuan(
        model.upstream_input_cost_micro_cents_per_million,
      ),
      upstream_output_cost_yuan_per_million: microCentsToYuan(
        model.upstream_output_cost_micro_cents_per_million,
      ),
    })),
    keys,
    channels,
    announcements,
    feedback,
    rechargeRequests,
    paymentSettings,
    channelMonitorSettings,
    customerGroups,
    logs,
    ledger,
    modelStats: modelStats.map((row) => mapFinanceRow(row as Record<string, unknown>)),
    customerStats: customerStats.map((row) => mapFinanceRow(row as Record<string, unknown>)),
    operationLogs,
  });
}

export async function createAnnouncementHandler(req: Request, res: Response) {
  const title = String(req.body?.title || "").trim();
  const content = String(req.body?.content || "").trim();
  const isActive = Boolean(req.body?.isActive);
  const announcement = await createAnnouncement({ title, content, isActive });
  writeAdminLog(req, {
    action: "create_announcement",
    targetType: "announcement",
    targetId: announcement.id,
    details: `公告：${announcement.title}，状态：${announcement.is_active ? "启用" : "禁用"}`,
  });
  res.json({ ok: true, announcement });
}

export async function toggleAnnouncementHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const active = Boolean(req.body?.active);
  await setAnnouncementActive(id, active);
  writeAdminLog(req, {
    action: active ? "enable_announcement" : "disable_announcement",
    targetType: "announcement",
    targetId: id,
  });
  res.json({ ok: true });
}

export async function deleteAnnouncementHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  await deleteAnnouncement(id);
  writeAdminLog(req, {
    action: "delete_announcement",
    targetType: "announcement",
    targetId: id,
  });
  res.json({ ok: true });
}

export async function updateFeedbackStatusHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const status = String(req.body?.status || "open");
  await setClientFeedbackStatus(id, status);
  const action =
    status === "closed"
      ? "close_client_feedback"
      : status === "completed"
        ? "complete_client_feedback"
        : "open_client_feedback";
  writeAdminLog(req, {
    action,
    targetType: "client_feedback",
    targetId: id,
    details: `状态：${status}`,
  });
  res.json({ ok: true });
}

export async function reviewRechargeRequestHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const status = String(req.body?.status || "");
  const adminNote = String(req.body?.adminNote || "");
  const session = getSession(req);
  await reviewRechargeRequest({
    id,
    status,
    adminNote,
    adminUsername: session.username,
  });
  writeAdminLog(req, {
    action: status === "approved" ? "approve_recharge_request" : "reject_recharge_request",
    targetType: "recharge_request",
    targetId: id,
    details: `状态：${status}${adminNote ? `，备注：${adminNote}` : ""}`,
  });
  res.json({ ok: true });
}

export async function savePaymentSettingsHandler(req: Request, res: Response) {
  const settings = await updatePaymentSettings({
    method: String(req.body?.method || "manual"),
    payeeName: String(req.body?.payeeName || ""),
    accountInfo: String(req.body?.accountInfo || ""),
    qrImageUrl: String(req.body?.qrImageUrl || ""),
    instructions: String(req.body?.instructions || ""),
    minRechargeYuan: String(req.body?.minRechargeYuan || "0"),
    isActive: Boolean(req.body?.isActive),
  });
  writeAdminLog(req, {
    action: "update_payment_settings",
    targetType: "payment_settings",
    targetId: 1,
    details: `收款方式：${settings.method}，最低充值：${centsToYuan(settings.min_recharge_cents)} 元`,
  });
  res.json({ ok: true, settings });
}

export function backupDatabaseHandler(req: Request, res: Response) {
  res.status(410).json({ error: "运行时数据库已迁移到 PostgreSQL，请使用 PostgreSQL 备份工具导出数据" });
}

export async function customerDetailHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const summary = await getCustomerSummary(id);
  if (!summary) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }

  const [keys, logs, ledger] = await Promise.all([
    listApiKeysForAdmin(id),
    listCallLogsByCustomer(id, 100),
    listLedger(id, 100),
  ]);

  res.json({
    customer: {
      ...summary.customer,
      balance_yuan: centsToYuan(summary.customer.balance_cents),
      frozen_yuan: centsToYuan(summary.customer.frozen_cents),
    },
    usage: {
      ...summary.usage,
      total_cost_yuan: centsToYuan(summary.usage.total_cost_cents),
      upstream_cost_yuan: microCentsToYuan(summary.usage.cost_micro_cents),
      profit_yuan: microCentsToProfitYuan(
        summary.usage.total_cost_cents,
        summary.usage.cost_micro_cents,
      ),
      profit_rate_percent: profitRatePercent(
        summary.usage.total_cost_cents,
        summary.usage.cost_micro_cents,
      ),
    },
    finance: {
      ...summary.finance,
      total_recharge_yuan: centsToYuan(summary.finance.total_recharge_cents),
    },
    keyStats: summary.keyStats,
    keys,
    logs,
    ledger,
  });
}

export async function createCustomerHandler(req: Request, res: Response) {
  const name = String(req.body?.name || "").trim();
  const loginUsername = String(req.body?.loginUsername || "").trim();
  const loginPassword = String(req.body?.loginPassword || "");
  const groupId = Number(req.body?.groupId || 1);
  if (!name) {
    res.status(400).json({ error: "客户名称不能为空" });
    return;
  }
  const customer = await createCustomer({ name, loginUsername, loginPassword, groupId });
  writeAdminLog(req, {
    action: "create_customer",
    targetType: "customer",
    targetId: customer.id,
    details: `客户：${customer.name}，分组：${customer.group_name || customer.group_id}${loginUsername ? `，登录账号：${loginUsername}` : ""}`,
  });
  res.json({ customer });
}

export async function saveCustomerGroupHandler(req: Request, res: Response) {
  const group = await upsertCustomerGroup({
    id: Number(req.body?.id || 0) || undefined,
    name: String(req.body?.name || "").trim(),
    priceMultiplier: String(req.body?.priceMultiplier || "1").trim(),
    isDefault: Boolean(req.body?.isDefault),
  });
  writeAdminLog(req, {
    action: req.body?.id ? "update_customer_group" : "create_customer_group",
    targetType: "customer_group",
    targetId: group.id,
    details: `分组：${group.name}，价格倍率：${(group.price_multiplier_bps / 10000).toFixed(4)}，默认：${group.is_default ? "是" : "否"}`,
  });
  res.json({ ok: true, group });
}

export async function updateCustomerGroupHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const groupId = Number(req.body?.groupId || 0);
  const customer = await getCustomer(id);
  if (!customer) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }
  await setCustomerGroup(id, groupId);
  const updated = await getCustomer(id);
  writeAdminLog(req, {
    action: "update_customer_group",
    targetType: "customer",
    targetId: id,
    details: `客户：${customer.name}，分组：${updated?.group_name || groupId}`,
  });
  res.json({ ok: true, customer: updated });
}

export async function resetCustomerLoginHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const loginUsername = String(req.body?.loginUsername || "").trim();
  const loginPassword = String(req.body?.loginPassword || "");
  const customer = await getCustomer(id);
  if (!customer) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }
  await setCustomerLogin({ customerId: id, loginUsername, loginPassword });
  writeAdminLog(req, {
    action: customer.login_username ? "reset_customer_login" : "create_customer_login",
    targetType: "customer",
    targetId: id,
    details: `客户：${customer.name}，登录账号：${loginUsername}`,
  });
  res.json({ ok: true });
}

export async function toggleCustomerLoginFrozenHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const frozen = Boolean(req.body?.frozen);
  const customer = await getCustomer(id);
  if (!customer) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }
  await setCustomerLoginFrozen(id, frozen);
  writeAdminLog(req, {
    action: frozen ? "freeze_customer_login" : "unfreeze_customer_login",
    targetType: "customer",
    targetId: id,
    details: `客户：${customer.name}，登录账号：${customer.login_username || "未开通"}`,
  });
  res.json({ ok: true });
}

export async function toggleCustomerHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const customer = await getCustomer(id);
  if (!customer) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }
  await setCustomerActive(id, !customer.is_active);
  writeAdminLog(req, {
    action: customer.is_active ? "disable_customer" : "enable_customer",
    targetType: "customer",
    targetId: id,
    details: `客户：${customer.name}`,
  });
  res.json({ ok: true });
}

export async function rechargeHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const amount = String(req.body?.amount || "").trim();
  const note = String(req.body?.note || "手动充值").trim();
  await addBalance(id, amount, note);
  const customer = await getCustomer(id);
  writeAdminLog(req, {
    action: "recharge_customer",
    targetType: "customer",
    targetId: id,
    details: `客户：${customer?.name || id}，金额：${amount} 元，备注：${note}`,
  });
  res.json({ ok: true });
}

export async function createKeyHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const name = String(req.body?.name || "默认 Key").trim();
  const result = await createCustomerApiKey(id, name);
  writeAdminLog(req, {
    action: "create_api_key",
    targetType: "api_key",
    targetId: result.id,
    details: `客户 ID：${id}，Key 名称：${name}，预览：${result.preview}`,
  });
  res.json(result);
}

export async function toggleKeyHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const active = Boolean(req.body?.active);
  await setApiKeyActive(id, active);
  writeAdminLog(req, {
    action: active ? "enable_api_key" : "disable_api_key",
    targetType: "api_key",
    targetId: id,
  });
  res.json({ ok: true });
}

export async function deleteKeyHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  await deleteApiKey(id);
  writeAdminLog(req, {
    action: "delete_api_key",
    targetType: "api_key",
    targetId: id,
  });
  res.json({ ok: true });
}

export async function renameKeyHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const name = String(req.body?.name || "").trim();
  await renameApiKey(id, name);
  writeAdminLog(req, {
    action: "rename_api_key",
    targetType: "api_key",
    targetId: id,
    details: `新名称：${name}`,
  });
  res.json({ ok: true });
}

export async function updateKeyRateLimitHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const limit = Number(req.body?.rateLimitPerMinute);
  await updateApiKeyRateLimit(id, limit);
  writeAdminLog(req, {
    action: "update_api_key_rate_limit",
    targetType: "api_key",
    targetId: id,
    details: `每分钟上限：${limit}`,
  });
  res.json({ ok: true });
}

export async function updateKeyLimitsHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const dailyQuotaYuan = String(req.body?.dailyQuotaYuan || "0").trim();
  const monthlyQuotaYuan = String(req.body?.monthlyQuotaYuan || "0").trim();
  const totalQuotaYuan = String(req.body?.totalQuotaYuan || "0").trim();
  const allowedModels = String(req.body?.allowedModels || "").trim();
  const maxTokensLimit = Number(req.body?.maxTokensLimit || 0);

  await updateApiKeyLimits({
    id,
    dailyQuotaYuan,
    monthlyQuotaYuan,
    totalQuotaYuan,
    allowedModels,
    maxTokensLimit,
  });
  writeAdminLog(req, {
    action: "update_api_key_limits",
    targetType: "api_key",
    targetId: id,
    details: `日额度：${dailyQuotaYuan || "0"} 元，月额度：${monthlyQuotaYuan || "0"} 元，总额度：${totalQuotaYuan || "0"} 元，允许模型：${allowedModels || "不限"}，max_tokens 上限：${maxTokensLimit || 0}`,
  });
  res.json({ ok: true });
}

export async function updateAdminProfileHandler(req: Request, res: Response) {
  const session = getSession(req);
  if (!session.adminId) {
    res.status(401).json({ error: "未登录管理员后台" });
    return;
  }

  const username = String(req.body?.username || "").trim();
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  const confirmPassword = String(req.body?.confirmPassword || "");

  if (!username || !currentPassword) {
    res.status(400).json({ error: "账号和当前密码不能为空" });
    return;
  }
  if (newPassword && newPassword !== confirmPassword) {
    res.status(400).json({ error: "两次输入的新密码不一致" });
    return;
  }
  if (newPassword && newPassword.length < 8) {
    res.status(400).json({ error: "新密码至少 8 位" });
    return;
  }

  await updateAdminProfile({
    id: session.adminId,
    username,
    currentPassword,
    newPassword: newPassword || undefined,
  });

  const reqWithSession = req as Request & { session?: Session };
  reqWithSession.session = { adminId: session.adminId, username };
  writeAdminLog(req, {
    action: "update_admin_profile",
    targetType: "admin",
    targetId: session.adminId,
    details: newPassword ? "修改账号和密码" : "修改账号",
  });
  res.json({ ok: true, username });
}

export async function saveModelHandler(req: Request, res: Response) {
  const publicName = String(req.body?.publicName || "").trim();
  const upstreamName = String(req.body?.upstreamName || publicName).trim();
  const provider = String(req.body?.provider || "deepseek").trim();
  const cacheHitInputPriceYuan = String(req.body?.cacheHitInputPriceYuan ?? "").trim();
  const inputPriceYuan = String(req.body?.inputPriceYuan ?? "").trim();
  const outputPriceYuan = String(req.body?.outputPriceYuan ?? "").trim();
  const upstreamCacheHitInputCostYuan = String(
    req.body?.upstreamCacheHitInputCostYuan ?? "0",
  ).trim();
  const upstreamInputCostYuan = String(req.body?.upstreamInputCostYuan ?? "0").trim();
  const upstreamOutputCostYuan = String(req.body?.upstreamOutputCostYuan ?? "0").trim();
  const isActive = Boolean(req.body?.isActive);

  if (!publicName || !upstreamName || !cacheHitInputPriceYuan || !inputPriceYuan || !outputPriceYuan) {
    res.status(400).json({ error: "模型名、上游模型名、缓存命中输入价、缓存未命中输入价和输出价都不能为空" });
    return;
  }

  await upsertModel({
    publicName,
    upstreamName,
    provider,
    cacheHitInputPriceYuan,
    inputPriceYuan,
    outputPriceYuan,
    upstreamCacheHitInputCostYuan,
    upstreamInputCostYuan,
    upstreamOutputCostYuan,
    isActive,
  });
  writeAdminLog(req, {
    action: "upsert_model",
    targetType: "model",
    details: `对外模型：${publicName}，供应商：${provider}，上游模型：${upstreamName}，输入价缓存命中：${cacheHitInputPriceYuan} 元/百万，输入价缓存未命中：${inputPriceYuan} 元/百万，输出价：${outputPriceYuan} 元/百万，上游输入成本缓存命中：${upstreamCacheHitInputCostYuan} 元/百万，上游输入成本缓存未命中：${upstreamInputCostYuan} 元/百万，上游输出成本：${upstreamOutputCostYuan} 元/百万，状态：${isActive ? "启用" : "禁用"}`,
  });
  res.json({ ok: true });
}

export async function deleteModelHandler(req: Request, res: Response) {
  const id = Number(req.params.id || 0);
  const result = await deleteModel(id);
  writeAdminLog(req, {
    action: "delete_model",
    targetType: "model",
    targetId: id,
    details: `模型：${result.model.public_name}，删除方式：${result.mode === "soft" ? "隐藏并禁用，保留历史记录" : "直接删除"}`,
  });
  res.json({ ok: true, mode: result.mode });
}

export async function saveUpstreamChannelHandler(req: Request, res: Response) {
  const id = Number(req.body?.id || 0) || undefined;
  const name = String(req.body?.name || "").trim();
  const provider = String(req.body?.provider || "deepseek").trim();
  const protocol = String(req.body?.protocol || "openai-compatible").trim();
  const baseUrl = String(req.body?.baseUrl || "").trim();
  const apiKey = String(req.body?.apiKey || "").trim();
  const models = String(req.body?.models || "").trim();
  const priority = Number(req.body?.priority || 0);
  const isActive = Boolean(req.body?.isActive);

  const channel = await upsertUpstreamChannel({
    id,
    name,
    provider,
    protocol,
    baseUrl,
    apiKey,
    models,
    priority,
    isActive,
  });
  writeAdminLog(req, {
    action: id ? "update_upstream_channel" : "create_upstream_channel",
    targetType: "upstream_channel",
    targetId: channel.id,
    details: `渠道：${channel.name}，类型：${channel.provider}，协议：${channel.protocol}，Base URL：${channel.base_url}，模型：${channel.models || "不限"}，状态：${channel.is_active ? "启用" : "禁用"}`,
  });
  res.json({ ok: true, channel });
}

export async function toggleUpstreamChannelHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const active = Boolean(req.body?.active);
  const channel = await getUpstreamChannel(id);
  if (!channel) {
    res.status(404).json({ error: "渠道不存在" });
    return;
  }
  await setUpstreamChannelActive(id, active);
  writeAdminLog(req, {
    action: active ? "enable_upstream_channel" : "disable_upstream_channel",
    targetType: "upstream_channel",
    targetId: id,
    details: `渠道：${channel.name}`,
  });
  res.json({ ok: true });
}

export async function deleteUpstreamChannelHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const channel = await getUpstreamChannel(id);
  if (!channel) {
    res.status(404).json({ error: "渠道不存在" });
    return;
  }
  await deleteUpstreamChannel(id);
  writeAdminLog(req, {
    action: "delete_upstream_channel",
    targetType: "upstream_channel",
    targetId: id,
    details: `渠道：${channel.name}`,
  });
  res.json({ ok: true });
}

export async function testUpstreamChannelHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const channel = await getUpstreamChannel(id);
  if (!channel) {
    res.status(404).json({ error: "渠道不存在" });
    return;
  }

  const result = await testUpstreamChannel(channel);
  writeAdminLog(req, {
    action: "test_upstream_channel",
    targetType: "upstream_channel",
    targetId: id,
    details: `渠道：${channel.name}，${result.message}`,
  });
  if (!result.ok) {
    res.status(502).json({ error: result.message });
    return;
  }
  res.json({ ok: true, message: result.message });
}

export async function testAllUpstreamChannelsHandler(req: Request, res: Response) {
  const result = await testAllActiveUpstreamChannels();
  for (const item of result.results) {
    writeAdminLog(req, {
      action: "test_upstream_channel",
      targetType: "upstream_channel",
      targetId: item.id,
      details: `渠道：${item.name}，${item.message}`,
    });
  }
  writeAdminLog(req, {
    action: "test_all_upstream_channels",
    targetType: "upstream_channel",
    details: `测试启用渠道 ${result.total} 个，成功 ${result.succeeded} 个，失败 ${result.failed} 个`,
  });
  res.json(result);
}

export async function saveChannelMonitorSettingsHandler(req: Request, res: Response) {
  const settings = await updateChannelMonitorSettings({
    enabled: Boolean(req.body?.enabled),
    intervalMinutes: Number(req.body?.intervalMinutes || 5),
  });
  writeAdminLog(req, {
    action: "update_channel_monitor_settings",
    targetType: "channel_monitor_settings",
    targetId: 1,
    details: `自动检测：${settings.enabled ? "启用" : "关闭"}，间隔：${settings.interval_minutes} 分钟`,
  });
  res.json({ ok: true, settings });
}
