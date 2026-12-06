import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser, UserRole } from "../lib/types";

const session = vi.hoisted(() => ({ role: null as string | null }));

// Справжній requireRole, але без Supabase: користувача підставляє тест.
vi.mock("../middleware/auth", async () => {
  const actual = await vi.importActual<typeof import("../middleware/auth")>("../middleware/auth");
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      if (!session.role) {
        const { AppError } = await import("../lib/errors");
        throw new AppError(401, "UNAUTHORIZED", "Missing access token");
      }
      c.set("user", { id: "u1", role: session.role } as Partial<PublicUser>);
      await next();
    }
  };
});

const { app } = await import("../app");

const ID = "00000000-0000-4000-8000-000000000000";
const FILE = "11111111-1111-4111-8111-111111111111";

const endpoints: [string, string, unknown?][] = [
  ["GET", `/admin/orders/${ID}/print-jobs`],
  ["POST", `/admin/orders/${ID}/print-jobs`],
  ["POST", `/admin/print-jobs/${ID}/retry`],
  ["GET", "/admin/print-queue"],
  ["GET", "/admin/print-queue/groups"],
  ["GET", `/admin/order-items/${ID}/print-files`],
  ["POST", `/admin/order-items/${ID}/print-files`, { fileId: FILE, kind: "direct" }]
];

// Клієнт Supabase створюється лише для налаштувань: до мережі ці тести не доходять.
const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service"
};

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(
    path,
    {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    },
    env
  );
}

describe("print queue access", () => {
  beforeEach(() => {
    session.role = null;
  });

  it.each(endpoints)("rejects anonymous %s %s", async (method, path, body) => {
    expect((await call(method, path, body)).status).toBe(401);
  });

  it.each(["customer", "moderator"] as UserRole[])("forbids %s", async (role) => {
    session.role = role;
    for (const [method, path, body] of endpoints) {
      expect((await call(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });
});

describe("print queue validation", () => {
  beforeEach(() => {
    session.role = "admin";
  });

  async function expect422(method: string, path: string, body?: unknown) {
    const response = await call(method, path, body);
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  }

  it("rejects bad queue filters before touching the database", async () => {
    await expect422("GET", "/admin/print-queue?page=0");
    await expect422("GET", "/admin/print-queue?limit=500");
    await expect422("GET", "/admin/print-queue?printJobStatus=done");
    await expect422("GET", "/admin/print-queue/groups?groupBy=price");
  });

  it("rejects an invalid print file body", async () => {
    await expect422("POST", `/admin/order-items/${ID}/print-files`, { kind: "direct" });
    await expect422("POST", `/admin/order-items/${ID}/print-files`, { fileId: "x", kind: "direct" });
    await expect422("POST", `/admin/order-items/${ID}/print-files`, { fileId: FILE, kind: "flat" });
    await expect422("POST", `/admin/order-items/${ID}/print-files`, { fileId: FILE, kind: "direct", personalizationIndex: -1 });
  });

  it("requires an Idempotency-Key for a valid print file request", async () => {
    await expect422("POST", `/admin/order-items/${ID}/print-files`, { fileId: FILE, kind: "direct" });
  });

  it("answers 404 for ids that are not UUIDs", async () => {
    for (const [method, path] of [
      ["GET", "/admin/orders/nope/print-jobs"],
      ["POST", "/admin/orders/nope/print-jobs"],
      ["POST", "/admin/print-jobs/nope/retry"],
      ["GET", "/admin/order-items/nope/print-files"]
    ] as const) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(404);
    }
  });
});
