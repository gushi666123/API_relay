import express from "express";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupDatabaseHandler,
  createAnnouncementHandler,
  createCustomerHandler,
  saveCustomerGroupHandler,
  createKeyHandler,
  customerDetailHandler,
  deleteAnnouncementHandler,
  deleteModelHandler,
  deleteUpstreamChannelHandler,
  deleteKeyHandler,
  dashboardHandler,
  loginHandler,
  logoutHandler,
  meHandler,
  rechargeHandler,
  requireAdmin,
  requireAdminIp,
  renameKeyHandler,
  reviewRechargeRequestHandler,
  resetCustomerLoginHandler,
  saveChannelMonitorSettingsHandler,
  savePaymentSettingsHandler,
  saveModelHandler,
  saveUpstreamChannelHandler,
  testAllUpstreamChannelsHandler,
  testUpstreamChannelHandler,
  toggleCustomerHandler,
  toggleCustomerLoginFrozenHandler,
  updateCustomerGroupHandler,
  toggleAnnouncementHandler,
  toggleUpstreamChannelHandler,
  toggleKeyHandler,
  updateAdminProfileHandler,
  updateFeedbackStatusHandler,
  updateKeyLimitsHandler,
  updateKeyRateLimitHandler,
} from "./admin.js";
import {
  clientCreateFeedbackHandler,
  clientCreateKeyHandler,
  clientCreateRechargeRequestHandler,
  clientDashboardHandler,
  clientDeleteKeyHandler,
  clientDeleteFeedbackHandler,
  clientLoginHandler,
  clientLogoutHandler,
  clientMeHandler,
  clientUpdateKeyHandler,
  clientUpdatePasswordHandler,
  requireClient,
} from "./client.js";
import { config } from "./config.js";
import { checkPostgres, closePostgres } from "./postgres.js";
import { checkRedis, closeRedis, connectRedis } from "./redis-client.js";
import {
  cleanupStuckReservationsRuntime,
  getChannelMonitorSettingsRuntime,
  migrateRuntime,
} from "./runtime-db.js";
import { testAllActiveUpstreamChannels } from "./channel-monitor.js";
import { messagesHandler } from "./anthropic.js";
import { chatCompletionsHandler, listModelsHandler } from "./openai.js";
import { sessionMiddleware } from "./session.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(__dirname, "../public");

const app = express();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization,Content-Type,x-api-key,anthropic-version",
  );
  res.setHeader("Access-Control-Max-Age", "86400");

  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }

  next();
});

app.use(express.json({ limit: "2mb" }));
app.use((req, res, next) => {
  void sessionMiddleware(req, res, next).catch(next);
});
app.use("/static", express.static(publicDir));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/v1/models", listModelsHandler);
app.post("/v1/chat/completions", chatCompletionsHandler);
app.post("/v1/messages", messagesHandler);

app.use("/admin", requireAdminIp);

app.get("/admin", (_req, res) => {
  res.sendFile(resolve(publicDir, "admin.html"));
});
app.use("/admin/static", express.static(publicDir));
app.get("/admin/api/me", meHandler);
app.post("/admin/api/login", loginHandler);
app.post("/admin/api/logout", logoutHandler);
app.post("/admin/api/profile", requireAdmin, updateAdminProfileHandler);
app.post("/admin/api/payment-settings", requireAdmin, savePaymentSettingsHandler);
app.post("/admin/api/channel-monitor-settings", requireAdmin, saveChannelMonitorSettingsHandler);
app.post("/admin/api/backup", requireAdmin, backupDatabaseHandler);
app.get("/admin/api/dashboard", requireAdmin, dashboardHandler);
app.post("/admin/api/customers", requireAdmin, createCustomerHandler);
app.post("/admin/api/customer-groups", requireAdmin, saveCustomerGroupHandler);
app.get("/admin/api/customers/:id/detail", requireAdmin, customerDetailHandler);
app.post("/admin/api/customers/:id/toggle", requireAdmin, toggleCustomerHandler);
app.post("/admin/api/customers/:id/group", requireAdmin, updateCustomerGroupHandler);
app.post("/admin/api/customers/:id/login", requireAdmin, resetCustomerLoginHandler);
app.post("/admin/api/customers/:id/login/freeze", requireAdmin, toggleCustomerLoginFrozenHandler);
app.post("/admin/api/customers/:id/recharge", requireAdmin, rechargeHandler);
app.post("/admin/api/customers/:id/keys", requireAdmin, createKeyHandler);
app.post("/admin/api/keys/:id/toggle", requireAdmin, toggleKeyHandler);
app.post("/admin/api/keys/:id/delete", requireAdmin, deleteKeyHandler);
app.post("/admin/api/keys/:id/rename", requireAdmin, renameKeyHandler);
app.post("/admin/api/keys/:id/rate-limit", requireAdmin, updateKeyRateLimitHandler);
app.post("/admin/api/keys/:id/limits", requireAdmin, updateKeyLimitsHandler);
app.post("/admin/api/models", requireAdmin, saveModelHandler);
app.post("/admin/api/models/:id/delete", requireAdmin, deleteModelHandler);
app.post("/admin/api/announcements", requireAdmin, createAnnouncementHandler);
app.post("/admin/api/announcements/:id/toggle", requireAdmin, toggleAnnouncementHandler);
app.post("/admin/api/announcements/:id/delete", requireAdmin, deleteAnnouncementHandler);
app.post("/admin/api/feedback/:id/status", requireAdmin, updateFeedbackStatusHandler);
app.post("/admin/api/recharge-requests/:id/status", requireAdmin, reviewRechargeRequestHandler);
app.post("/admin/api/channels", requireAdmin, saveUpstreamChannelHandler);
app.post("/admin/api/channels/test-all", requireAdmin, testAllUpstreamChannelsHandler);
app.post("/admin/api/channels/:id/toggle", requireAdmin, toggleUpstreamChannelHandler);
app.post("/admin/api/channels/:id/delete", requireAdmin, deleteUpstreamChannelHandler);
app.post("/admin/api/channels/:id/test", requireAdmin, testUpstreamChannelHandler);

app.get("/client", (_req, res) => {
  res.sendFile(resolve(publicDir, "client.html"));
});
app.get("/client/api/me", clientMeHandler);
app.post("/client/api/login", clientLoginHandler);
app.post("/client/api/logout", clientLogoutHandler);
app.get("/client/api/dashboard", requireClient, clientDashboardHandler);
app.post("/client/api/password", requireClient, clientUpdatePasswordHandler);
app.post("/client/api/keys", requireClient, clientCreateKeyHandler);
app.post("/client/api/keys/:id", requireClient, clientUpdateKeyHandler);
app.post("/client/api/keys/:id/delete", requireClient, clientDeleteKeyHandler);
app.post("/client/api/recharge-requests", requireClient, clientCreateRechargeRequestHandler);
app.post("/client/api/feedback", requireClient, clientCreateFeedbackHandler);
app.post("/client/api/feedback/:id/delete", requireClient, clientDeleteFeedbackHandler);

app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const message = error instanceof Error ? error.message : "请求解析失败";
    res.status(400).json({
      error: {
        message,
        type: "invalid_request_error",
        code: "invalid_json",
      },
    });
  },
);

app.use((req, res) => {
  res.status(404).json({ error: `未找到路径：${req.method} ${req.path}` });
});

let channelMonitorRunning = false;
let channelMonitorTimer: NodeJS.Timeout | null = null;
let initialChannelMonitorTimer: NodeJS.Timeout | null = null;
let stuckReservationTimer: NodeJS.Timeout | null = null;
let server: ReturnType<typeof app.listen> | null = null;

function channelMonitorDue(settings: Awaited<ReturnType<typeof getChannelMonitorSettingsRuntime>>) {
  if (!settings.last_run_at) return true;
  const lastRun = new Date(settings.last_run_at).getTime();
  if (!Number.isFinite(lastRun)) return true;
  return Date.now() - lastRun >= Math.max(1, settings.interval_minutes) * 60_000;
}

async function maybeRunChannelMonitor() {
  if (channelMonitorRunning) return;
  const settings = await getChannelMonitorSettingsRuntime();
  if (!settings.enabled) return;
  if (!channelMonitorDue(settings)) return;
  channelMonitorRunning = true;
  try {
    const result = await testAllActiveUpstreamChannels({ recordMonitorRun: true });
    console.log(
      `Channel monitor: total=${result.total} succeeded=${result.succeeded} failed=${result.failed}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Channel monitor failed: ${message}`);
  } finally {
    channelMonitorRunning = false;
  }
}

async function startRuntime() {
  await migrateRuntime();
  await checkPostgres();
  await connectRedis();
  await checkRedis();
  channelMonitorTimer = setInterval(() => {
    void maybeRunChannelMonitor();
  }, 60_000);
  initialChannelMonitorTimer = setTimeout(() => {
    void maybeRunChannelMonitor();
  }, 10_000);
  stuckReservationTimer = setInterval(() => {
    void cleanupStuckReservationsRuntime().catch((error) => {
      console.error(`Stuck reservation cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, 60_000);
  await cleanupStuckReservationsRuntime();
}

export const runtimeReady = startRuntime()
  .then(() => {
    server = app.listen(config.port, () => {
      console.log(`API Relay listening on http://localhost:${config.port}`);
      console.log(`Admin UI: http://localhost:${config.port}/admin`);
      console.log(`Client UI: http://localhost:${config.port}/client`);
    });
  })
  .catch(async (error) => {
    console.error(`Runtime startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    await Promise.allSettled([closeRedis(), closePostgres()]);
    throw error;
  });

export function stopServer() {
  if (channelMonitorTimer) clearInterval(channelMonitorTimer);
  if (initialChannelMonitorTimer) clearTimeout(initialChannelMonitorTimer);
  if (stuckReservationTimer) clearInterval(stuckReservationTimer);
  return new Promise<void>((resolve, reject) => {
    const finish = async () => {
      await Promise.allSettled([closeRedis(), closePostgres()]);
      resolve();
    };
    if (!server) {
      void finish();
      return;
    }
    server.close((error) => {
      if (error) reject(error);
      else void finish();
    });
  });
}
