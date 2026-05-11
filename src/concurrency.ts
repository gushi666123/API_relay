import { config } from "./config.js";
import { redis } from "./redis-client.js";

export type ConcurrencyLease = {
  id: string;
  keys: string[];
};

const acquireScript = `
local lease = ARGV[1]
local ttl = tonumber(ARGV[2])
for i = 1, #KEYS do
  local limit = tonumber(ARGV[2 + i])
  local count = tonumber(redis.call('SCARD', KEYS[i]) or '0')
  if count >= limit then
    return i
  end
end
for i = 1, #KEYS do
  redis.call('SADD', KEYS[i], lease)
  redis.call('PEXPIRE', KEYS[i], ttl)
end
return 0
`;

const releaseScript = `
for i = 1, #KEYS do
  redis.call('SREM', KEYS[i], ARGV[1])
end
return 1
`;

export class ConcurrencyLimitError extends Error {
  constructor(
    message: string,
    public readonly scope: "global" | "key" | "upstream",
  ) {
    super(message);
    this.name = "ConcurrencyLimitError";
  }
}

function leaseId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function acquireRequestConcurrency(apiKeyId: number) {
  const lease: ConcurrencyLease = {
    id: leaseId(),
    keys: ["concurrency:global", `concurrency:key:${apiKeyId}`],
  };
  const result = Number(
    await redis.eval(acquireScript, {
      keys: lease.keys,
      arguments: [
        lease.id,
        String(config.concurrencyLeaseMs),
        String(config.globalConcurrencyLimit),
        String(config.keyConcurrencyLimit),
      ],
    }),
  );
  if (result === 1) throw new ConcurrencyLimitError("全局并发已满", "global");
  if (result === 2) throw new ConcurrencyLimitError("当前 API Key 并发已满", "key");
  return lease;
}

export async function acquireUpstreamConcurrency(channelId: number) {
  const lease: ConcurrencyLease = {
    id: leaseId(),
    keys: [`concurrency:upstream:${channelId}`],
  };
  const result = Number(
    await redis.eval(acquireScript, {
      keys: lease.keys,
      arguments: [
        lease.id,
        String(config.concurrencyLeaseMs),
        String(config.upstreamConcurrencyLimit),
      ],
    }),
  );
  if (result === 1) throw new ConcurrencyLimitError("上游渠道并发已满", "upstream");
  return lease;
}

export async function releaseConcurrency(lease: ConcurrencyLease | null | undefined) {
  if (!lease) return;
  await redis.eval(releaseScript, {
    keys: lease.keys,
    arguments: [lease.id],
  });
}
