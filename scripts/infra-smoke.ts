import { checkPostgres, closePostgres, migratePostgres } from "../src/postgres.js";
import { checkRedis, closeRedis } from "../src/redis-client.js";
import {
  acquireRequestConcurrency,
  acquireUpstreamConcurrency,
  releaseConcurrency,
} from "../src/concurrency.js";
import { checkApiKeyRateLimit } from "../src/rate-limit.js";

async function main() {
  await migratePostgres();
  await checkPostgres();
  await checkRedis();
  const apiKey = {
    id: 999001,
    rate_limit_per_minute: 2,
  };
  const first = await checkApiKeyRateLimit(apiKey as never);
  if (!first.allowed) throw new Error("Redis API Key 限流首个请求不应被拒绝");
  const requestLease = await acquireRequestConcurrency(999001);
  const upstreamLease = await acquireUpstreamConcurrency(999001);
  await releaseConcurrency(upstreamLease);
  await releaseConcurrency(requestLease);
  console.log("infra smoke passed");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([closeRedis(), closePostgres()]);
  });
