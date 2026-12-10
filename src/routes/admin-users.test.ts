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
const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service"
};

const endpoints: [string, string, unknown?][] = [
  ["GET", "/admin/stats"],
  ["GET", "/admin/audit-logs"],
  ["GET", "/admin/users"],
  ["PATCH", `/admin/users/${ID}`, { status: "blocked" }]
];

function call(method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    },
    env
  );
}

describe("admin stats, audit and users access", () => {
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

describe("admin stats, audit and users validation", () => {
  beforeEach(() => {
    session.role = "admin";
  });

  async function expect422(method: string, path: string, body?: unknown) {
    const response = await call(method, path, body);
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  }

  it("rejects a bad stats period", async () => {
    await expect422("GET", "/admin/stats?from=2026-12-10&to=2026-12-01");
    await expect422("GET", "/admin/stats?from=tomorrow");
  });

  it("rejects bad audit filters", async () => {
    await expect422("GET", "/admin/audit-logs?actorId=nope");
    await expect422("GET", "/admin/audit-logs?from=never");
    await expect422("GET", "/admin/audit-logs?page=0");
  });

  it("rejects bad user filters and update bodies", async () => {
    await expect422("GET", "/admin/users?role=owner");
    await expect422("GET", "/admin/users?status=banned");
    await expect422("PATCH", `/admin/users/${ID}`, {});
    await expect422("PATCH", `/admin/users/${ID}`, { status: "deleted" });
    await expect422("PATCH", `/admin/users/${ID}`, { role: "owner" });
  });

  it("answers 404 for a user id that is not a UUID", async () => {
    expect((await call("PATCH", "/admin/users/nope", { status: "blocked" })).status).toBe(404);
  });
});
