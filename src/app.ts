import { Hono } from "hono";
import { cors } from "hono/cors";
import { etag } from "hono/etag";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./env";
import { errorHandler, notFoundHandler } from "./lib/errors";
import { requestId } from "./middleware/request-id";
import { routes } from "./routes";

export const app = new Hono<AppEnv>();

app.use("*", requestId);
app.use("*", logger());
app.use("*", secureHeaders());
app.use(
  "*",
  cors({
    origin: (origin, c) => {
      const env = (c as unknown as { env?: Partial<AppEnv["Bindings"]> }).env;
      const isProduction = env?.APP_ENV === "production";
      const devOrigins = [
        "http://localhost:5173",
        "http://localhost:4173",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:4173"
      ];
      const allowed = [
        env?.APP_ORIGIN,
        ...(isProduction ? [] : devOrigins)
      ].filter((value): value is string => Boolean(value));

      return allowed.includes(origin) ? origin : null;
    },
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Authorization",
      "Content-Type",
      "Idempotency-Key",
      "X-Request-Id"
    ],
    exposeHeaders: ["X-Request-Id", "Retry-After"],
    credentials: true,
    maxAge: 600
  })
);

const publicReadPaths = [
  "/products",
  "/products/*",
  "/designs",
  "/designs/*",
  "/categories",
  "/config",
  "/search"
];
for (const path of publicReadPaths) app.use(path, etag());

const uuidPath = /^\/designs\/[0-9a-f-]{36}$/i;
const publicCache = new Set(["/products", "/categories", "/config", "/search", "/designs"]);

app.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" || c.res.status !== 200) return;
  if (c.res.headers.has("cache-control")) return;

  const path = c.req.path;
  if (publicCache.has(path) || path.startsWith("/products/") || uuidPath.test(path)) {
    c.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    return;
  }
  if (
    ["/orders", "/users", "/designs", "/notifications", "/admin", "/moderation", "/personalization", "/uploads", "/invoices", "/payments", "/auth"].some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`)
    )
  ) {
    c.header("Cache-Control", "private, no-store");
  }
});

app.get("/", (c) => {
  return c.json({
    name: "des-backend",
    version: "0.1.1",
    docs: "https://github.com/Designer-Inc/des-docs"
  });
});

app.route("/", routes);
app.notFound(notFoundHandler);
app.onError(errorHandler);
