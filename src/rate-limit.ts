import type { ApiKeyRecord } from "./types.js";
import { redis } from "./redis-client.js";

const WINDOW_MS = 60_000;

export async function checkApiKeyRateLimit(apiKey: ApiKeyRecord) {
  const limit = Number(apiKey.rate_limit_per_minute || 0);
  if (limit <= 0) {
    return { allowed: true, remaining: null, retryAfterSeconds: 0 };
  }

  const key = `rate:api-key:${apiKey.id}:${Math.floor(Date.now() / WINDOW_MS)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.pExpire(key, WINDOW_MS);
  if (count > limit) {
    const ttl = await redis.pTTL(key);
    const retryAfterSeconds = Math.max(1, Math.ceil(Math.max(ttl, 0) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  return {
    allowed: true,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: 0,
  };
}
