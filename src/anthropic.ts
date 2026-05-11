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
  estimateTextTokens,
  fetchWithTimeout,
  safeJsonParse,
  shouldTryNextUpstreamStatus,
  upstreamApiUrlCandidates,
} from "./utils.js";

type AnthropicRequestBody = {
  model?: string;
  messages?: unknown[];
  system?: unknown;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
};

type UpstreamResult = {
  response: globalThis.Response;
  channelId: number;
  channelName: string;
  lease?: ConcurrencyLease;
};

function getAnthropicToken(req: Request) {
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim()) return xApiKey.trim();
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || "";
}

function sendAnthropicError(res: Response, status: number, message: string, type = "api_error") {
  res.status(status).json({
    type: "error",
    error: {
      type,
      message,
    },
  });
}

function estimatePromptTokens(body: AnthropicRequestBody) {
  return estimateTextTokens({
    system: body.system,
    messages: body.messages ?? [],
  });
}

function estimateCompletionTokens(body: AnthropicRequestBody) {
  const requested = Number(body.max_tokens || 0);
  if (Number.isFinite(requested) && requested > 0) return Math.ceil(requested);
  return config.defaultMaxTokens;
}

function channelUrls(channel: UpstreamChannel, path: string) {
  return upstreamApiUrlCandidates(channel.base_url, path, "anthropic");
}

function isLikelyHtmlResponse(response: globalThis.Response) {
  const contentType = response.headers.get("content-type") || "";
  return /\btext\/html\b/i.test(contentType);
}

function isWrappedUpstreamError(data: unknown) {
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  if (row.type === "error" && row.error) return true;
  if (row.success === false) return true;
  if (row.code != null && row.msg != null) return true;
  if (row.error && typeof row.error === "object") return true;
  return false;
}

function wrappedErrorMessage(data: unknown) {
  if (!data || typeof data !== "object") return "上游返回业务错误";
  const row = data as Record<string, unknown>;
  if (typeof row.msg === "string") return row.msg;
  if (row.error && typeof row.error === "object") {
    const error = row.error as Record<string, unknown>;
    if (typeof error.message === "string") return error.message;
  }
  if (typeof row.message === "string") return row.message;
  return JSON.stringify(row).slice(0, 500);
}

async function forwardToAnthropicUpstream(
  body: AnthropicRequestBody,
  model: ModelConfig,
  signal?: AbortSignal,
): Promise<UpstreamResult> {
  const upstreamBody: AnthropicRequestBody = {
    ...body,
    model: model.upstream_name,
  };
  if (!upstreamBody.max_tokens) upstreamBody.max_tokens = config.defaultMaxTokens;

  const channels = await listActiveUpstreamChannelsForModelRuntime(model, "anthropic");
  if (!channels.length) {
    throw new Error(`没有可用的 ${model.provider} Anthropic / Claude 上游渠道`);
  }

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
      let response: globalThis.Response | null = null;
      try {
        for (const url of channelUrls(channel, "/messages")) {
          response = await fetchWithTimeout(
            url,
            {
              method: "POST",
              headers: {
                "x-api-key": apiKey,
                Authorization: `Bearer ${apiKey}`,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
              },
              body: JSON.stringify(upstreamBody),
            },
            config.upstreamTimeoutMs,
            signal,
          );
          if (response.status !== 404) break;
        }
      } catch (error) {
        await releaseConcurrency(lease);
        throw error;
      }
      const latencyMs = Date.now() - started;
      if (!response) {
        await releaseConcurrency(lease);
        errors.push(`${channel.name}: 未生成可用请求地址`);
        continue;
      }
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
      if (response.ok && isLikelyHtmlResponse(response)) {
        await releaseConcurrency(lease);
        const message = "返回 HTML 页面，不是 Anthropic API 响应，请检查 Base URL";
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

  throw new Error(`所有 Anthropic 上游渠道都不可用：${errors.join("；")}`);
}

function usageFromAnthropic(data: unknown): ChatUsage | null {
  if (!data || typeof data !== "object") return null;
  const usage = (data as { usage?: Record<string, unknown> }).usage;
  if (!usage || typeof usage !== "object") return null;
  return {
    prompt_tokens: Number(usage.input_tokens || 0) || undefined,
    completion_tokens: Number(usage.output_tokens || 0) || undefined,
    total_tokens:
      Number(usage.input_tokens || 0) + Number(usage.output_tokens || 0) || undefined,
  };
}

function usageNumbers(
  usage: ChatUsage | null,
  estimatedPromptTokens: number,
  estimatedCompletionTokens: number,
) {
  const promptTokens = Math.max(1, Math.ceil(Number(usage?.prompt_tokens || estimatedPromptTokens)));
  const completionTokens = Math.max(
    0,
    Math.ceil(Number(usage?.completion_tokens ?? estimatedCompletionTokens)),
  );
  return {
    promptTokens,
    completionTokens,
    totalTokens: Math.max(promptTokens + completionTokens, Number(usage?.total_tokens || 0)),
  };
}

async function handleAnthropicNonStream(input: {
  req: Request;
  res: Response;
  body: AnthropicRequestBody;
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
    const upstreamResult = await forwardToAnthropicUpstream(input.body, input.model);
    try {
      const upstream = upstreamResult.response;
      const raw = await upstream.text();
      const data = safeJsonParse<Record<string, unknown>>(raw, {});

      if (!upstream.ok || isWrappedUpstreamError(data)) {
        await releaseReservationRuntime(reservation.id, "Anthropic 上游请求失败，释放预扣");
        const status = upstream.ok ? 502 : upstream.status;
        await finishCallLogRuntime(callLogId, {
          status: "failed",
          httpStatus: status,
          upstreamChannelId: upstreamResult.channelId,
          upstreamChannelName: upstreamResult.channelName,
          errorMessage: wrappedErrorMessage(data),
        });
        sendAnthropicError(input.res, status, wrappedErrorMessage(data), "api_error");
        return;
      }

      const used = usageNumbers(
        usageFromAnthropic(data),
        input.estimatedPromptTokens,
        input.estimatedCompletionTokens,
      );
      const actualCents = await settleReservationRuntime({
        reservationId: reservation.id,
        promptTokens: used.promptTokens,
        completionTokens: used.completionTokens,
        model: input.model,
      });
      await finishCallLogRuntime(callLogId, {
        status: "succeeded",
        httpStatus: upstream.status,
        upstreamChannelId: upstreamResult.channelId,
        upstreamChannelName: upstreamResult.channelName,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: used.promptTokens,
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
    await releaseReservationRuntime(reservation.id, "Anthropic 请求异常，释放预扣");
    await finishCallLogRuntime(callLogId, {
      status: "failed",
      httpStatus,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function handleAnthropicStream(input: {
  req: Request;
  res: Response;
  body: AnthropicRequestBody;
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
  const upstreamController = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let upstreamLeaseReleased = false;
  const releaseUpstreamLease = async () => {
    if (upstreamLeaseReleased) return;
    upstreamLeaseReleased = true;
    await releaseConcurrency(upstreamResult?.lease);
  };

  try {
    upstreamResult = await forwardToAnthropicUpstream(input.body, input.model, upstreamController.signal);
    const upstream = upstreamResult.response;

    const contentType = upstream.headers.get("content-type") || "";
    if (
      !upstream.ok ||
      !upstream.body ||
      !/\btext\/event-stream\b/i.test(contentType)
    ) {
      const raw = await upstream.text();
      const data = safeJsonParse<Record<string, unknown>>(raw, {});
      const status = upstream.ok ? 502 : upstream.status;
      await releaseUpstreamLease();
      await releaseReservationRuntime(reservation.id, "Anthropic 上游流式请求失败，释放预扣");
      await finishCallLogRuntime(callLogId, {
        status: "failed",
        httpStatus: status,
        upstreamChannelId: upstreamResult.channelId,
        upstreamChannelName: upstreamResult.channelName,
        errorMessage: wrappedErrorMessage(data),
      });
      sendAnthropicError(input.res, status, wrappedErrorMessage(data), "api_error");
      return;
    }

    input.res.status(upstream.status);
    input.res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    input.res.setHeader("Cache-Control", "no-cache, no-transform");
    input.res.setHeader("Connection", "keep-alive");
    input.res.flushHeaders?.();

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
        completionTokens: used.completionTokens,
        model: input.model,
      });
      await finishCallLogRuntime(callLogId, {
        status: "succeeded",
        httpStatus: upstream.status,
        upstreamChannelId: upstreamResult?.channelId ?? null,
        upstreamChannelName: upstreamResult?.channelName ?? null,
        promptTokens: used.promptTokens,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: used.promptTokens,
        completionTokens: used.completionTokens,
        totalTokens: used.totalTokens,
        costCents: actualCents,
      });
    };

    input.res.on("close", () => {
      if (!settled && !input.res.writableEnded) {
        upstreamController.abort(new Error("客户端断开连接"));
        void reader?.cancel("客户端断开连接").catch(() => {});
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

    const decoder = new TextDecoder();
    reader = upstream.body.getReader();
    let buffer = "";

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
          if (!payload) continue;
          const parsed = safeJsonParse<Record<string, unknown> | null>(payload, null);
          const usage = usageFromAnthropic(parsed);
          if (usage) lastUsage = usage;
        }
      }
    }

    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        const parsed = safeJsonParse<Record<string, unknown> | null>(payload, null);
        const usage = usageFromAnthropic(parsed);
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
      await releaseReservationRuntime(reservation.id, "Anthropic 流式请求异常，释放预扣");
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
      sendAnthropicError(input.res, httpStatus, error instanceof Error ? error.message : String(error), "rate_limit_error");
    } else {
      input.res.end();
    }
  }
}

export async function messagesHandler(req: Request, res: Response) {
  const token = getAnthropicToken(req);
  if (!token) {
    sendAnthropicError(res, 401, "缺少 x-api-key 或 Authorization: Bearer API Key", "authentication_error");
    return;
  }

  const auth = await authenticateApiKeyRuntime(token);
  if (!auth) {
    sendAnthropicError(res, 401, "API Key 无效或已禁用", "authentication_error");
    return;
  }

  const requestLease = await acquireRequestConcurrency(auth.apiKey.id).catch((error) => {
    if (error instanceof ConcurrencyLimitError) return error;
    throw error;
  });
  if (requestLease instanceof ConcurrencyLimitError) {
    sendAnthropicError(res, requestLease.scope === "upstream" ? 503 : 429, requestLease.message, "rate_limit_error");
    return;
  }

  try {
    const rateLimit = await checkApiKeyRateLimit(auth.apiKey);
    if (!rateLimit.allowed) {
      res.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      sendAnthropicError(res, 429, `请求过于频繁，请 ${rateLimit.retryAfterSeconds} 秒后再试`, "rate_limit_error");
      return;
    }
    if (rateLimit.remaining !== null) {
      res.setHeader("X-RateLimit-Remaining", String(rateLimit.remaining));
    }

    const body = req.body as AnthropicRequestBody;
    if (!body || typeof body !== "object") {
      sendAnthropicError(res, 400, "请求体必须是 JSON 对象", "invalid_request_error");
      return;
    }
    if (!body.model || typeof body.model !== "string") {
      sendAnthropicError(res, 400, "缺少 model", "invalid_request_error");
      return;
    }
    if (!Array.isArray(body.messages)) {
      sendAnthropicError(res, 400, "缺少 messages 数组", "invalid_request_error");
      return;
    }

    const model = await getModelByPublicNameRuntime(body.model);
    if (!model || !model.is_active) {
      sendAnthropicError(res, 404, `模型未启用：${body.model}`, "not_found_error");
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
      sendAnthropicError(
        res,
        403,
        error instanceof Error ? error.message : String(error),
        "permission_error",
      );
      return;
    }

    if (body.stream) {
      await handleAnthropicStream({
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

    await handleAnthropicNonStream({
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
      sendAnthropicError(res, error.scope === "upstream" ? 503 : 429, error.message, "rate_limit_error");
      return;
    }
    sendAnthropicError(res, 500, error instanceof Error ? error.message : String(error));
  } finally {
    await releaseConcurrency(requestLease);
  }
}
