import type { Request, Response } from "express";
import { config } from "./config.js";
import {
  acquireRequestConcurrency,
  acquireUpstreamConcurrency,
  ConcurrencyLimitError,
  type ConcurrencyLease,
  releaseConcurrency,
} from "./concurrency.js";
import {
  authenticateApiKeyRuntime,
  createCallLogRuntime,
  finishCallLogRuntime,
  getModelByPublicNameRuntime,
  getUpstreamChannelApiKeyRuntime,
  listActiveUpstreamChannelsForModelRuntime,
  listModelsRuntime,
  recordUpstreamChannelFailureRuntime,
  recordUpstreamChannelSuccessRuntime,
  releaseReservationRuntime,
  reserveBalanceRuntime,
  settleReservationRuntime,
  validateApiKeyRequestLimitsRuntime,
} from "./runtime-db.js";
import { checkApiKeyRateLimit } from "./rate-limit.js";
import type { ChatUsage, ModelConfig, UpstreamChannel } from "./types.js";
import {
  asOpenAIError,
  estimateTextTokens,
  fetchWithTimeout,
  normalizeBaseUrl,
  safeJsonParse,
  shouldTryNextUpstreamStatus,
  upstreamApiUrl,
} from "./utils.js";

export type ChatRequestBody = {
  model?: string;
  messages?: unknown[];
  stream?: boolean;
  max_tokens?: number;
  stream_options?: Record<string, unknown>;
  [key: string]: unknown;
};

export type UpstreamResult = {
  response: globalThis.Response;
  channelId: number | null;
  channelName: string;
  lease?: ConcurrencyLease;
};

function getBearerToken(req: Request) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || "";
}

function sendOpenAIError(res: Response, status: number, message: string, code = "relay_error") {
  res.status(status).json(asOpenAIError(message, status, code).body);
}

function estimatePromptTokens(body: ChatRequestBody) {
  return estimateTextTokens(body.messages ?? body);
}

function estimateCompletionTokens(body: ChatRequestBody) {
  const requested = Number(body.max_tokens || body.max_completion_tokens || 0);
  if (Number.isFinite(requested) && requested > 0) {
    return Math.ceil(requested);
  }
  return config.defaultMaxTokens;
}

function upstreamUrl(path: string) {
  return `${normalizeBaseUrl(config.deepseekBaseUrl)}/${path.replace(/^\/+/, "")}`;
}

function channelUrl(channel: UpstreamChannel, path: string) {
  return upstreamApiUrl(channel.base_url, path, "openai-compatible");
}

export async function forwardToUpstream(
  body: ChatRequestBody,
  model: ModelConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult> {
  const upstreamBody: ChatRequestBody = {
    ...body,
    model: model.upstream_name,
  };

  if (!upstreamBody.max_tokens && !upstreamBody.max_completion_tokens) {
    upstreamBody.max_tokens = config.defaultMaxTokens;
  }

  if (body.stream) {
    upstreamBody.stream_options = {
      ...(typeof body.stream_options === "object" && body.stream_options
        ? body.stream_options
        : {}),
      include_usage: true,
    };
  }

  const channels = await listActiveUpstreamChannelsForModelRuntime(model);
  const errors: string[] = [];

  for (const channel of channels) {
    const apiKey = getUpstreamChannelApiKeyRuntime(channel);
    if (!apiKey) {
      errors.push(`${channel.name}: 未配置 API Key`);
      continue;
    }

    try {
      const lease = await acquireUpstreamConcurrency(channel.id);
      const started = Date.now();
      let response: globalThis.Response;
      try {
        response = await fetchWithTimeout(
          channelUrl(channel, "/chat/completions"),
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(upstreamBody),
          },
          config.upstreamTimeoutMs,
          signal,
        );
      } catch (error) {
        await releaseConcurrency(lease);
        throw error;
      }
      const latencyMs = Date.now() - started;
      if (shouldTryNextUpstreamStatus(response.status)) {
        await releaseConcurrency(lease);
        const message = `HTTP ${response.status}`;
        await recordUpstreamChannelFailureRuntime({
          id: channel.id,
          message,
          cooldownMinutes: config.channelFailureCooldownMinutes,
          latencyMs,
        });
        errors.push(`${channel.name}: ${message}`);
        continue;
      }
      await recordUpstreamChannelSuccessRuntime(channel.id, latencyMs);
      return {
        response,
        channelId: channel.id,
        channelName: channel.name,
        lease,
      };
    } catch (error) {
      if (error instanceof ConcurrencyLimitError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      await recordUpstreamChannelFailureRuntime({
        id: channel.id,
        message,
        cooldownMinutes: config.channelFailureCooldownMinutes,
        timeout: /超时|timeout/i.test(message),
      });
      errors.push(`${channel.name}: ${message}`);
    }
  }

  if (!channels.length && model.provider === "deepseek") {
    if (!config.deepseekApiKey) {
      throw new Error("没有可用上游渠道，且服务端未配置 DEEPSEEK_API_KEY");
    }
    const response = await fetchWithTimeout(
      upstreamUrl("/chat/completions"),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.deepseekApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(upstreamBody),
      },
      config.upstreamTimeoutMs,
      signal,
    );
    return {
      response,
      channelId: null,
      channelName: "DEEPSEEK_ENV",
    };
  }

  if (!channels.length) {
    throw new Error(`没有可用的 ${model.provider} 上游渠道，请先在后台渠道页添加并启用对应供应商渠道`);
  }

  throw new Error(`所有上游渠道都不可用：${errors.join("；")}`);
}

export function extractUsage(data: unknown): ChatUsage | null {
  if (!data || typeof data !== "object") return null;
  const usage = (data as { usage?: ChatUsage }).usage;
  if (!usage || typeof usage !== "object") return null;
  return usage;
}

export function usageNumbers(usage: ChatUsage | null, estimatedPrompt: number, estimatedCompletion: number) {
  const promptTokens = Math.max(1, Math.ceil(Number(usage?.prompt_tokens || estimatedPrompt)));
  const completionTokens = Math.max(
    0,
    Math.ceil(Number(usage?.completion_tokens ?? estimatedCompletion)),
  );
  const rawCacheHit = usage?.prompt_cache_hit_tokens;
  const rawCacheMiss = usage?.prompt_cache_miss_tokens;
  const hasCacheUsage = rawCacheHit != null || rawCacheMiss != null;
  const promptCacheHitTokens = hasCacheUsage
    ? Math.max(
        0,
        Math.ceil(Number(rawCacheHit ?? promptTokens - Number(rawCacheMiss || 0))),
      )
    : 0;
  const promptCacheMissTokens = hasCacheUsage
    ? Math.max(0, Math.ceil(Number(rawCacheMiss ?? promptTokens - promptCacheHitTokens)))
    : promptTokens;
  return {
    promptTokens,
    promptCacheHitTokens,
    promptCacheMissTokens,
    completionTokens,
    totalTokens: Math.max(
      promptTokens + completionTokens,
      Math.ceil(Number(usage?.total_tokens || 0)),
    ),
  };
}

async function handleNonStream(input: {
  req: Request;
  res: Response;
  body: ChatRequestBody;
  model: ModelConfig;
  auth: NonNullable<Awaited<ReturnType<typeof authenticateApiKeyRuntime>>>;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
}) {
  const reservation = await reserveBalanceRuntime({
    customerId: input.auth.customer.id,
    apiKeyId: input.auth.apiKey.id,
    model: input.model,
    estimatedPromptTokens: input.estimatedPromptTokens,
    estimatedCompletionTokens: input.estimatedCompletionTokens,
  });
  const callLogId = await createCallLogRuntime({
    customerId: input.auth.customer.id,
    apiKeyId: input.auth.apiKey.id,
    modelId: input.model.id,
    reservationId: reservation.id,
    stream: false,
    status: "started",
  });

  try {
    const upstreamResult = await forwardToUpstream(input.body, input.model);
    try {
      const upstream = upstreamResult.response;
      const raw = await upstream.text();
      const data = safeJsonParse<Record<string, unknown>>(raw, {});
      const usage = extractUsage(data);

      if (!upstream.ok) {
        await releaseReservationRuntime(reservation.id, "上游请求失败，释放预扣");
        await finishCallLogRuntime(callLogId, {
          status: "failed",
          httpStatus: upstream.status,
          upstreamChannelId: upstreamResult.channelId,
          upstreamChannelName: upstreamResult.channelName,
          errorMessage: raw.slice(0, 1000),
        });
        input.res.status(upstream.status).type(upstream.headers.get("content-type") || "application/json").send(raw);
        return;
      }

      const used = usageNumbers(
        usage,
        input.estimatedPromptTokens,
        input.estimatedCompletionTokens,
      );
      const actualCents = await settleReservationRuntime({
        reservationId: reservation.id,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: used.promptCacheHitTokens,
        promptCacheMissTokens: used.promptCacheMissTokens,
        completionTokens: used.completionTokens,
        model: input.model,
      });
      await finishCallLogRuntime(callLogId, {
        status: "succeeded",
        httpStatus: upstream.status,
        upstreamChannelId: upstreamResult.channelId,
        upstreamChannelName: upstreamResult.channelName,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: used.promptCacheHitTokens,
        promptCacheMissTokens: used.promptCacheMissTokens,
        completionTokens: used.completionTokens,
        totalTokens: used.totalTokens,
        costCents: actualCents,
      });

      input.res
        .status(upstream.status)
        .type(upstream.headers.get("content-type") || "application/json")
        .send(raw);
    } finally {
      await releaseConcurrency(upstreamResult.lease);
    }
  } catch (error) {
    const httpStatus = error instanceof ConcurrencyLimitError ? 503 : 500;
    await releaseReservationRuntime(reservation.id, "请求异常，释放预扣");
    await finishCallLogRuntime(callLogId, {
      status: "failed",
      httpStatus,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function handleStream(input: {
  req: Request;
  res: Response;
  body: ChatRequestBody;
  model: ModelConfig;
  auth: NonNullable<Awaited<ReturnType<typeof authenticateApiKeyRuntime>>>;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
}) {
  const reservation = await reserveBalanceRuntime({
    customerId: input.auth.customer.id,
    apiKeyId: input.auth.apiKey.id,
    model: input.model,
    estimatedPromptTokens: input.estimatedPromptTokens,
    estimatedCompletionTokens: input.estimatedCompletionTokens,
  });
  const callLogId = await createCallLogRuntime({
    customerId: input.auth.customer.id,
    apiKeyId: input.auth.apiKey.id,
    modelId: input.model.id,
    reservationId: reservation.id,
    stream: true,
    status: "started",
  });

  let settled = false;
  let lastUsage: ChatUsage | null = null;
  let upstreamResult: UpstreamResult | null = null;
  let upstreamLeaseReleased = false;
  const upstreamController = new AbortController();
  const releaseUpstreamLease = async () => {
    if (upstreamLeaseReleased) return;
    upstreamLeaseReleased = true;
    await releaseConcurrency(upstreamResult?.lease);
  };

  try {
    upstreamResult = await forwardToUpstream(input.body, input.model, upstreamController.signal);
    const upstream = upstreamResult.response;

    if (!upstream.ok || !upstream.body) {
      const raw = await upstream.text();
      await releaseUpstreamLease();
      await releaseReservationRuntime(reservation.id, "上游流式请求失败，释放预扣");
      await finishCallLogRuntime(callLogId, {
        status: "failed",
        httpStatus: upstream.status,
        upstreamChannelId: upstreamResult.channelId,
        upstreamChannelName: upstreamResult.channelName,
        errorMessage: raw.slice(0, 1000),
      });
      input.res.status(upstream.status).type(upstream.headers.get("content-type") || "application/json").send(raw);
      return;
    }

    input.res.status(upstream.status);
    input.res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    input.res.setHeader("Cache-Control", "no-cache, no-transform");
    input.res.setHeader("Connection", "keep-alive");
    input.res.flushHeaders?.();

    const decoder = new TextDecoder();
    const reader = upstream.body.getReader();
    let buffer = "";

    const settleWithUsage = async () => {
      if (settled) return;
      settled = true;
      const used = usageNumbers(
        lastUsage,
        input.estimatedPromptTokens,
        input.estimatedCompletionTokens,
      );
      const actualCents = await settleReservationRuntime({
        reservationId: reservation.id,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: used.promptCacheHitTokens,
        promptCacheMissTokens: used.promptCacheMissTokens,
        completionTokens: used.completionTokens,
        model: input.model,
      });
      await finishCallLogRuntime(callLogId, {
        status: "succeeded",
        httpStatus: upstream.status,
        upstreamChannelId: upstreamResult?.channelId ?? null,
        upstreamChannelName: upstreamResult?.channelName ?? null,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: used.promptCacheHitTokens,
        promptCacheMissTokens: used.promptCacheMissTokens,
        completionTokens: used.completionTokens,
        totalTokens: used.totalTokens,
        costCents: actualCents,
      });
    };

    input.res.on("close", () => {
      if (!settled && !input.res.writableEnded) {
        upstreamController.abort(new Error("客户端断开连接"));
        void reader.cancel("客户端断开连接").catch(() => {});
        void releaseUpstreamLease();
        void releaseReservationRuntime(reservation.id, "客户端断开，释放预扣");
        void finishCallLogRuntime(callLogId, {
          status: "cancelled",
          httpStatus: 499,
          upstreamChannelId: upstreamResult?.channelId ?? null,
          upstreamChannelName: upstreamResult?.channelName ?? null,
          errorMessage: "客户端断开连接",
        });
        settled = true;
      }
    });

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      input.res.write(chunk);
      buffer += chunk;

      const events = buffer.split(/\n\n/);
      buffer = events.pop() || "";
      for (const event of events) {
        for (const line of event.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          const parsed = safeJsonParse<Record<string, unknown> | null>(payload, null);
          const usage = extractUsage(parsed);
          if (usage) lastUsage = usage;
        }
      }
    }

    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        const parsed = safeJsonParse<Record<string, unknown> | null>(payload, null);
        const usage = extractUsage(parsed);
        if (usage) lastUsage = usage;
      }
    }

    await settleWithUsage();
    await releaseUpstreamLease();
    input.res.end();
  } catch (error) {
    await releaseUpstreamLease();
    if (!settled) {
      const httpStatus = error instanceof ConcurrencyLimitError ? 503 : 500;
      await releaseReservationRuntime(reservation.id, "流式请求异常，释放预扣");
      await finishCallLogRuntime(callLogId, {
        status: "failed",
        httpStatus,
        upstreamChannelId: upstreamResult?.channelId ?? null,
        upstreamChannelName: upstreamResult?.channelName ?? null,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
    if (!input.res.headersSent) {
      const httpStatus = error instanceof ConcurrencyLimitError ? 503 : 500;
      sendOpenAIError(input.res, httpStatus, error instanceof Error ? error.message : String(error));
    } else {
      input.res.end();
    }
  }
}

export async function listModelsHandler(_req: Request, res: Response) {
  const models = await listModelsRuntime(false);
  res.json({
    object: "list",
    data: models.map((model) => ({
      id: model.public_name,
      object: "model",
      created: Math.floor(new Date(model.created_at).getTime() / 1000),
      owned_by: "api-relay",
    })),
  });
}

export async function chatCompletionsHandler(req: Request, res: Response) {
  const token = getBearerToken(req);
  if (!token) {
    sendOpenAIError(res, 401, "缺少 Authorization: Bearer API Key", "missing_api_key");
    return;
  }

  const auth = await authenticateApiKeyRuntime(token);
  if (!auth) {
    sendOpenAIError(res, 401, "API Key 无效或已禁用", "invalid_api_key");
    return;
  }

  const requestLease = await acquireRequestConcurrency(auth.apiKey.id).catch((error) => {
    if (error instanceof ConcurrencyLimitError) return error;
    throw error;
  });
  if (requestLease instanceof ConcurrencyLimitError) {
    sendOpenAIError(res, requestLease.scope === "upstream" ? 503 : 429, requestLease.message, "concurrency_exceeded");
    return;
  }

  try {
    const rateLimit = await checkApiKeyRateLimit(auth.apiKey);
    if (!rateLimit.allowed) {
      res.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      sendOpenAIError(
        res,
        429,
        `请求过于频繁，请 ${rateLimit.retryAfterSeconds} 秒后再试`,
        "rate_limit_exceeded",
      );
      return;
    }
    if (rateLimit.remaining !== null) {
      res.setHeader("X-RateLimit-Remaining", String(rateLimit.remaining));
    }

    const body = req.body as ChatRequestBody;
    if (!body || typeof body !== "object") {
      sendOpenAIError(res, 400, "请求体必须是 JSON 对象");
      return;
    }

    if (!body.model || typeof body.model !== "string") {
      sendOpenAIError(res, 400, "缺少 model");
      return;
    }

    if (!Array.isArray(body.messages)) {
      sendOpenAIError(res, 400, "缺少 messages 数组");
      return;
    }

    const model = await getModelByPublicNameRuntime(body.model);
    if (!model || !model.is_active) {
      sendOpenAIError(res, 404, `模型未启用：${body.model}`, "model_not_found");
      return;
    }

    const estimatedPromptTokens = estimatePromptTokens(body);
    const estimatedCompletionTokens = estimateCompletionTokens(body);
    try {
      await validateApiKeyRequestLimitsRuntime({
        apiKey: auth.apiKey,
        model,
        customer: auth.customer,
        estimatedPromptTokens,
        estimatedCompletionTokens,
      });
    } catch (error) {
      sendOpenAIError(
        res,
        403,
        error instanceof Error ? error.message : String(error),
        "key_limit_exceeded",
      );
      return;
    }

    if (body.stream) {
      await handleStream({
        req,
        res,
        body,
        model,
        auth,
        estimatedPromptTokens,
        estimatedCompletionTokens,
      });
      return;
    }

    await handleNonStream({
      req,
      res,
      body,
      model,
      auth,
      estimatedPromptTokens,
      estimatedCompletionTokens,
    });
  } catch (error) {
    if (error instanceof ConcurrencyLimitError) {
      sendOpenAIError(res, error.scope === "upstream" ? 503 : 429, error.message, "concurrency_exceeded");
      return;
    }
    sendOpenAIError(res, 500, error instanceof Error ? error.message : String(error));
  } finally {
    await releaseConcurrency(requestLease);
  }
}
