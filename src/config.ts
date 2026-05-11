import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadDotEnv(path = ".env") {
  const fullPath = resolve(process.cwd(), path);
  if (!existsSync(fullPath)) return;

  const content = readFileSync(fullPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;

    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

loadDotEnv();

function readIntEnv(name: string, fallback: number, options: { min: number; max?: number }) {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} 必须是整数`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < options.min || (options.max != null && value > options.max)) {
    const suffix = options.max == null ? `且 >= ${options.min}` : `，范围 ${options.min}-${options.max}`;
    throw new Error(`${name} 必须是安全整数${suffix}`);
  }
  return value;
}

export const config = {
  port: readIntEnv("PORT", 3000, { min: 1, max: 65535 }),
  databasePath: process.env.DATABASE_PATH || "./data/relay.sqlite",
  databaseUrl: process.env.DATABASE_URL || "postgres://api_relay:api_relay@127.0.0.1:5432/api_relay",
  redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
  deepseekApiKey: process.env.DEEPSEEK_API_KEY || "",
  adminSessionSecret:
    process.env.ADMIN_SESSION_SECRET || "dev-only-change-this-session-secret",
  keyEncryptionSecret:
    process.env.KEY_ENCRYPTION_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    "dev-only-change-this-key-secret",
  defaultMaxTokens: readIntEnv("DEFAULT_MAX_TOKENS", 2048, { min: 1, max: 1_000_000 }),
  upstreamTimeoutMs: readIntEnv("UPSTREAM_TIMEOUT_MS", 60_000, { min: 1_000, max: 3_600_000 }),
  channelTestTimeoutMs: readIntEnv("CHANNEL_TEST_TIMEOUT_MS", 10_000, { min: 1_000, max: 300_000 }),
  channelFailureCooldownMinutes: readIntEnv("CHANNEL_FAILURE_COOLDOWN_MINUTES", 5, { min: 1, max: 1440 }),
  globalConcurrencyLimit: readIntEnv("GLOBAL_CONCURRENCY_LIMIT", 200, { min: 1, max: 100_000 }),
  keyConcurrencyLimit: readIntEnv("KEY_CONCURRENCY_LIMIT", 20, { min: 1, max: 10_000 }),
  upstreamConcurrencyLimit: readIntEnv("UPSTREAM_CONCURRENCY_LIMIT", 50, { min: 1, max: 10_000 }),
  concurrencyLeaseMs: readIntEnv("CONCURRENCY_LEASE_MS", 120_000, { min: 1_000, max: 3_600_000 }),
  stuckReservationMinutes: readIntEnv("STUCK_RESERVATION_MINUTES", 30, { min: 1, max: 1440 }),
  adminAllowedIps: (process.env.ADMIN_ALLOWED_IPS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean),
  adminLoginMaxFailures: readIntEnv("ADMIN_LOGIN_MAX_FAILURES", 5, { min: 1, max: 100 }),
  adminLoginLockMinutes: readIntEnv("ADMIN_LOGIN_LOCK_MINUTES", 10, { min: 1, max: 1440 }),
};

export function getSecurityWarnings() {
  const warnings: string[] = [];
  if (!process.env.DEEPSEEK_API_KEY) warnings.push("未配置 DEEPSEEK_API_KEY");
  if (
    !process.env.ADMIN_SESSION_SECRET ||
    config.adminSessionSecret === "dev-only-change-this-session-secret"
  ) {
    warnings.push("ADMIN_SESSION_SECRET 仍是默认值");
  }
  if (
    !process.env.KEY_ENCRYPTION_SECRET ||
    config.keyEncryptionSecret === "dev-only-change-this-key-secret"
  ) {
    warnings.push("KEY_ENCRYPTION_SECRET 未单独配置");
  }
  if (!config.adminAllowedIps.length) {
    warnings.push("后台 IP 白名单未启用");
  }
  return warnings;
}
