import type { Context, Next } from "hono";
import type { AppEnv } from "../env";
import { AppError } from "../lib/errors";

interface Bucket {
  count: number;
  resetAt: number;
}

// shortcut: per-isolate memory, not a distributed limiter. Move to a Durable
// Object or Cloudflare Rate Limiting binding when production traffic grows.
const buckets = new Map<string, Bucket>();

export function resetRateLimits(): void {
  buckets.clear();
}

export function clientIp(c: Context<AppEnv>): string {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "unknown";
}

export function consume(key: string, limit: number, windowSeconds: number, now = Date.now()): boolean {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

export function rateLimit(options: {
  key: (c: Context<AppEnv>) => string;
  limit: number;
  windowSeconds: number;
}) {
  return async (c: Context<AppEnv>, next: Next) => {
    if (!consume(options.key(c), options.limit, options.windowSeconds)) {
      c.header("Retry-After", String(options.windowSeconds));
      throw new AppError(429, "RATE_LIMITED", "Забагато запитів. Спробуйте пізніше");
    }
    await next();
  };
}
