import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";
import { redis } from "./redis-client.js";

type Session = {
  adminId?: number;
  username?: string;
};

const COOKIE_NAME = "relay_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 12;

function sign(value: string) {
  return createHmac("sha256", config.adminSessionSecret).update(value).digest("base64url");
}

function verify(value: string, signature: string) {
  const expected = Buffer.from(sign(value));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function parseCookie(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

export async function sessionMiddleware(req: Request, res: Response, next: NextFunction) {
  const cookies = parseCookie(req.headers.cookie);
  const raw = cookies[COOKIE_NAME];
  let sid = "";
  let session: Session = {};

  if (raw) {
    const [value, signature] = raw.split(".");
    if (value && signature && verify(value, signature)) {
      sid = value;
      const stored = await redis.get(`session:${sid}`);
      session = stored ? JSON.parse(stored) as Session : {};
    }
  }

  if (!sid) {
    sid = randomBytes(24).toString("base64url");
  }

  const reqWithSession = req as Request & { session?: Session };
  reqWithSession.session = session;

  const originalJson = res.json.bind(res);
  res.json = (body?: unknown) => {
    void redis.set(`session:${sid}`, JSON.stringify(reqWithSession.session || {}), {
      EX: SESSION_TTL_SECONDS,
    });
    res.cookie(COOKIE_NAME, `${sid}.${sign(sid)}`, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_SECONDS * 1000,
    });
    return originalJson(body);
  };

  next();
}
