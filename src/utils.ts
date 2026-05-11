import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { config } from "./config.js";

const KEY_PREFIX = "sk-relay-";

export function nowIso() {
  return new Date().toISOString();
}

export function hashApiKey(apiKey: string) {
  return createHash("sha256").update(apiKey).digest("hex");
}

export function createApiKey() {
  return KEY_PREFIX + randomBytes(24).toString("base64url");
}

function encryptionKey() {
  return createHash("sha256").update(config.keyEncryptionSecret).digest();
}

export function encryptText(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(":");
}

export function decryptText(value: string | null | undefined) {
  if (!value) return null;
  const [version, ivText, tagText, encryptedText] = value.split(":");
  if (version !== "v1" || !ivText || !tagText || !encryptedText) return null;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(),
      Buffer.from(ivText, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encryptedText, "base64url")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("base64url");
  const hash = scryptSync(password, salt, 64).toString("base64url");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "base64url");
  return expected.length === candidate.length && timingSafeEqual(expected, candidate);
}

export function yuanToCents(value: string | number) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new Error("金额必须是非负人民币数字，最多两位小数");
  }
  const [yuan, fen = ""] = text.split(".");
  return Number(yuan) * 100 + Number(fen.padEnd(2, "0"));
}

export function centsToYuan(cents: number) {
  return (cents / 100).toFixed(2);
}

export function priceYuanToMicroCents(value: string | number) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error("模型价格必须是非负人民币数字，最多六位小数");
  }
  const [yuan, fraction = ""] = text.split(".");
  return Number(yuan) * 1_000_000 + Number(fraction.padEnd(6, "0"));
}

export function microCentsToYuan(microCents: number) {
  return (microCents / 1_000_000).toFixed(6);
}

export function estimateTextTokens(input: unknown) {
  const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const other = text.length - cjk;
  return Math.max(1, Math.ceil(cjk * 0.8 + other / 4));
}

export function costMicroCents(
  promptTokens: number,
  completionTokens: number,
  inputPriceMicroCentsPerMillion: number,
  outputPriceMicroCentsPerMillion: number,
) {
  return (
    Math.ceil((promptTokens * inputPriceMicroCentsPerMillion) / 1_000_000) +
    Math.ceil((completionTokens * outputPriceMicroCentsPerMillion) / 1_000_000)
  );
}

export function costMicroCentsDetailed(input: {
  promptCacheHitTokens: number;
  promptCacheMissTokens: number;
  completionTokens: number;
  cacheHitInputPriceMicroCentsPerMillion: number;
  cacheMissInputPriceMicroCentsPerMillion: number;
  outputPriceMicroCentsPerMillion: number;
}) {
  return (
    Math.ceil(
      (input.promptCacheHitTokens *
        input.cacheHitInputPriceMicroCentsPerMillion) /
        1_000_000,
    ) +
    Math.ceil(
      (input.promptCacheMissTokens *
        input.cacheMissInputPriceMicroCentsPerMillion) /
        1_000_000,
    ) +
    Math.ceil(
      (input.completionTokens * input.outputPriceMicroCentsPerMillion) /
        1_000_000,
    )
  );
}

export function microCentsToBillableCents(microCents: number) {
  if (microCents <= 0) return 0;
  return Math.max(1, Math.ceil(microCents / 10_000));
}

export function safeJsonParse<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.replace(/\/+$/, "");
}

export function upstreamApiUrl(
  baseUrl: string,
  path: string,
  protocol: "openai-compatible" | "anthropic" = "openai-compatible",
) {
  const base = normalizeBaseUrl(baseUrl);
  const cleanPath = path.replace(/^\/+/, "");
  if (/\/(v\d+|anthropic)$/.test(base)) {
    return `${base}/${cleanPath}`;
  }
  if (protocol === "anthropic") {
    return `${base}/v1/${cleanPath}`;
  }
  return `${base}/v1/${cleanPath}`;
}

export function upstreamApiUrlCandidates(
  baseUrl: string,
  path: string,
  protocol: "openai-compatible" | "anthropic" = "openai-compatible",
) {
  const base = normalizeBaseUrl(baseUrl);
  const cleanPath = path.replace(/^\/+/, "");
  if (protocol === "anthropic" && /\/anthropic$/.test(base)) {
    return [`${base}/v1/${cleanPath}`, `${base}/${cleanPath}`];
  }
  const candidates = [upstreamApiUrl(baseUrl, path, protocol)];
  return Array.from(new Set(candidates));
}

export function shouldTryNextUpstreamStatus(status: number) {
  return status === 401 || status === 402 || status === 403 || status === 429 || status >= 500;
}

export function asOpenAIError(message: string, status = 400, code = "relay_error") {
  return {
    status,
    body: {
      error: {
        message,
        type: "api_error",
        code,
      },
    },
  };
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

export function createTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal) {
  const controller = new AbortController();
  let done = false;
  const timeout = setTimeout(() => {
    if (done) return;
    controller.abort(new TimeoutError(`上游请求超时：${timeoutMs}ms`));
  }, timeoutMs);

  const abortFromExternal = () => {
    if (done) return;
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortFromExternal();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cancel: () => {
      done = true;
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", abortFromExternal);
    },
  };
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
) {
  const timeout = createTimeoutSignal(timeoutMs, externalSignal);
  try {
    return await fetch(url, {
      ...init,
      signal: timeout.signal,
    });
  } catch (error) {
    if (timeout.signal.aborted && error instanceof Error && error.name === "AbortError") {
      const reason = timeout.signal.reason;
      if (reason instanceof Error) throw reason;
      throw new Error("上游请求已取消");
    }
    throw error;
  } finally {
    timeout.cancel();
  }
}
