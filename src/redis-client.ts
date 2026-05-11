import { createClient } from "redis";
import { config } from "./config.js";

export const redis = createClient({
  url: config.redisUrl,
  socket: {
    reconnectStrategy: (retries) => Math.min(50 * retries, 1000),
  },
});

let connecting: Promise<void> | null = null;

export async function connectRedis() {
  if (redis.isOpen) return;
  if (!connecting) {
    connecting = redis.connect().then(() => undefined);
  }
  await connecting;
}

export async function checkRedis() {
  await connectRedis();
  await redis.ping();
}

export async function closeRedis() {
  if (redis.isOpen) await redis.quit();
}
