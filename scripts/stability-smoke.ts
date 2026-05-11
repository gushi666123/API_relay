import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function startHangingUpstream() {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (req.url === "/v1/chat/completions") {
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolveServer) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert(address && typeof address === "object", "无法启动假上游");
      resolveServer({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

async function main() {
  process.env.PORT = "3117";
  process.env.DEEPSEEK_API_KEY = "smoke-key";
  process.env.ADMIN_SESSION_SECRET = "stability-session-secret-123456789";
  process.env.KEY_ENCRYPTION_SECRET = "stability-key-secret-123456789";
  process.env.UPSTREAM_TIMEOUT_MS = "1200";
  process.env.CHANNEL_TEST_TIMEOUT_MS = "1000";
  process.env.CHANNEL_FAILURE_COOLDOWN_MINUTES = "1";

  const {
    addBalance,
    createCustomer,
    createCustomerApiKey,
    getCustomer,
    upsertModel,
    upsertUpstreamChannel,
  } = await import("../src/runtime-db.js");
  const { runtimeReady, stopServer } = await import("../src/server.js");
  await runtimeReady;

  const upstream = await startHangingUpstream();
  try {
    const modelName = `smoke-model-${Date.now()}`;
    await upsertModel({
      publicName: modelName,
      upstreamName: modelName,
      provider: "smoke",
      cacheHitInputPriceYuan: "0.1",
      inputPriceYuan: "0.1",
      outputPriceYuan: "0.1",
      isActive: true,
      upstreamCacheHitInputCostYuan: "0",
      upstreamInputCostYuan: "0",
      upstreamOutputCostYuan: "0",
    });
    await upsertUpstreamChannel({
      name: `hanging-smoke-${Date.now()}`,
      provider: "smoke",
      protocol: "openai-compatible",
      baseUrl: upstream.url,
      apiKey: "sk-smoke",
      models: modelName,
      priority: 0,
      isActive: true,
    });
    const customer = await createCustomer(`稳定性烟测客户-${Date.now()}`);
    await addBalance(customer.id, "1", "稳定性烟测充值");
    const key = (await createCustomerApiKey(customer.id, "smoke")).apiKey;

    await delay(500);
    const health = await fetch(`http://127.0.0.1:${process.env.PORT}/health`);
    assert(health.ok, `/health 失败：HTTP ${health.status}`);

    const started = Date.now();
    const requestController = new AbortController();
    const requestTimeout = setTimeout(() => {
      requestController.abort(new Error("本地烟测请求超时"));
    }, 8_000);
    const response = await fetch(
      `http://127.0.0.1:${process.env.PORT}/v1/chat/completions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 20,
        }),
        signal: requestController.signal,
      },
    );
    clearTimeout(requestTimeout);
    assert(!response.ok, "挂起上游请求应返回失败");
    assert(Date.now() - started < 6_000, "挂起上游请求没有及时超时");

    const after = await getCustomer(customer.id);
    assert(after, "烟测客户不存在");
    assert(after.frozen_cents === 0, `超时后仍有冻结余额：${after.frozen_cents}`);

    console.log("stability smoke passed");
  } finally {
    await upstream.close();
    await stopServer();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
