import type { Request, Response } from "express";
import {
  getCustomer,
  getCustomerSummary,
  getPaymentSettings,
  createClientFeedback,
  createRechargeRequest,
  createCustomerApiKey,
  deleteApiKeyByCustomer,
  deleteClientFeedbackByCustomer,
  listApiKeysForAdmin,
  listAnnouncements,
  listCallLogsByCustomer,
  listClientFeedbackByCustomer,
  listLedger,
  listModels,
  listRechargeRequestsByCustomer,
  updateApiKeyByCustomer,
  updateCustomerPassword,
  verifyCustomerLogin,
} from "./runtime-db.js";
import { centsToYuan, microCentsToYuan } from "./utils.js";

type ClientSession = {
  customerId?: number;
  customerUsername?: string;
};

function getClientSession(req: Request) {
  return (req as Request & { session?: ClientSession }).session || {};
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

export async function requireClient(req: Request, res: Response, next: () => void) {
  const session = getClientSession(req);
  if (!session.customerId) {
    res.status(401).json({ error: "未登录客户中心" });
    return;
  }
  const customer = await getCustomer(session.customerId);
  if (
    !customer ||
    !customer.is_active ||
    !customer.login_username ||
    !customer.login_password_hash ||
    customer.login_frozen
  ) {
    const reqWithSession = req as Request & { session?: ClientSession };
    reqWithSession.session = {};
    res.status(401).json({ error: "客户不存在、已禁用或登录已冻结" });
    return;
  }
  next();
}

export async function clientMeHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const customer = session.customerId ? await getCustomer(session.customerId) : null;
  const loggedIn = Boolean(
    customer?.is_active &&
      customer.login_username &&
      customer.login_password_hash &&
      !customer.login_frozen,
  );
  res.json({
    loggedIn,
    customerId: customer?.id || null,
    name: customer?.name || null,
    username: customer?.login_username || null,
  });
}

export async function clientLoginHandler(req: Request, res: Response) {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!username || !password) {
    res.status(400).json({ error: "请输入客户账号和密码" });
    return;
  }

  const customer = await verifyCustomerLogin(username, password);
  if (!customer) {
    res.status(401).json({ error: "客户账号或密码错误" });
    return;
  }

  const reqWithSession = req as Request & { session?: ClientSession };
  reqWithSession.session = {
    ...(reqWithSession.session || {}),
    customerId: customer.id,
    customerUsername: customer.login_username || undefined,
  };
  res.json({ ok: true, name: customer.name, username: customer.login_username });
}

export function clientLogoutHandler(req: Request, res: Response) {
  const reqWithSession = req as Request & { session?: ClientSession };
  reqWithSession.session = {};
  res.json({ ok: true });
}

export async function clientDashboardHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const customerId = Number(session.customerId);
  const summary = await getCustomerSummary(customerId);
  if (!summary) {
    res.status(404).json({ error: "客户不存在" });
    return;
  }
  const priceMultiplierBps = summary.customer.price_multiplier_bps ?? 10000;
  const applyPriceMultiplier = (value: number) =>
    Math.ceil((Number(value || 0) * priceMultiplierBps) / 10000);
  const [
    keys,
    logs,
    ledger,
    rechargeRequests,
    paymentSettings,
    announcements,
    feedback,
    models,
  ] = await Promise.all([
    listApiKeysForAdmin(customerId),
    listCallLogsByCustomer(customerId, 100),
    listLedger(customerId, 100),
    listRechargeRequestsByCustomer(customerId, 50),
    getPaymentSettings(),
    listAnnouncements(false),
    listClientFeedbackByCustomer(customerId, 20),
    listModels(),
  ]);

  res.json({
    customer: {
      ...summary.customer,
      login_password_hash: undefined,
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
    rechargeRequests,
    paymentSettings,
    announcements,
    feedback,
    models: models.map((model) => ({
      ...model,
      cache_hit_input_price_yuan_per_million: microCentsToYuan(
        applyPriceMultiplier(model.cache_hit_input_price_micro_cents_per_million),
      ),
      input_price_yuan_per_million: microCentsToYuan(
        applyPriceMultiplier(model.input_price_micro_cents_per_million),
      ),
      output_price_yuan_per_million: microCentsToYuan(
        applyPriceMultiplier(model.output_price_micro_cents_per_million),
      ),
    })),
  });
}

export async function clientCreateFeedbackHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const feedback = await createClientFeedback({
    customerId: Number(session.customerId),
    type: String(req.body?.type || "general"),
    subject: String(req.body?.subject || ""),
    content: String(req.body?.content || ""),
  });
  res.json({ ok: true, feedback });
}

export async function clientCreateRechargeRequestHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const request = await createRechargeRequest({
    customerId: Number(session.customerId),
    amount: String(req.body?.amount || "").trim(),
    note: String(req.body?.note || ""),
  });
  res.json({ ok: true, request });
}

export async function clientCreateKeyHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const name = String(req.body?.name || "默认 Key").trim();
  const result = await createCustomerApiKey(Number(session.customerId), name, {
    rateLimitPerMinute: Number(req.body?.rateLimitPerMinute ?? 60),
    dailyQuotaYuan: String(req.body?.dailyQuotaYuan || "0"),
    monthlyQuotaYuan: String(req.body?.monthlyQuotaYuan || "0"),
    totalQuotaYuan: String(req.body?.totalQuotaYuan || "0"),
    allowedModels: String(req.body?.allowedModels || ""),
    maxTokensLimit: Number(req.body?.maxTokensLimit || 0),
  });
  res.json(result);
}

export async function clientDeleteKeyHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  await deleteApiKeyByCustomer(Number(req.params.id), Number(session.customerId));
  res.json({ ok: true });
}

export async function clientUpdateKeyHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  await updateApiKeyByCustomer({
    id: Number(req.params.id),
    customerId: Number(session.customerId),
    name: String(req.body?.name || ""),
    rateLimitPerMinute: Number(req.body?.rateLimitPerMinute ?? 60),
    dailyQuotaYuan: String(req.body?.dailyQuotaYuan || "0"),
    monthlyQuotaYuan: String(req.body?.monthlyQuotaYuan || "0"),
    totalQuotaYuan: String(req.body?.totalQuotaYuan || "0"),
    allowedModels: String(req.body?.allowedModels || ""),
    maxTokensLimit: Number(req.body?.maxTokensLimit || 0),
  });
  res.json({ ok: true });
}

export async function clientDeleteFeedbackHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  await deleteClientFeedbackByCustomer(Number(req.params.id), Number(session.customerId));
  res.json({ ok: true });
}

export async function clientUpdatePasswordHandler(req: Request, res: Response) {
  const session = getClientSession(req);
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  const confirmPassword = String(req.body?.confirmPassword || "");

  if (!currentPassword || !newPassword || !confirmPassword) {
    res.status(400).json({ error: "当前密码、新密码和确认密码都不能为空" });
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({ error: "两次输入的新密码不一致" });
    return;
  }

  await updateCustomerPassword({
    customerId: Number(session.customerId),
    currentPassword,
    newPassword,
  });
  res.json({ ok: true });
}
