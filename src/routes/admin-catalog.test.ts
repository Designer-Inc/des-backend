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
const json = (body: unknown) => ({
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

const endpoints: [string, string, unknown?][] = [
  ["GET", "/admin/categories"],
  ["POST", "/admin/categories", { name: "Одяг" }],
  ["PATCH", `/admin/categories/${ID}`, { name: "Одяг" }],
  ["DELETE", `/admin/categories/${ID}`],
  ["GET", "/admin/products"],
  ["POST", "/admin/products", {}],
  ["GET", `/admin/products/${ID}`],
  ["PUT", `/admin/products/${ID}`, {}],
  ["DELETE", `/admin/products/${ID}`],
  ["PATCH", `/admin/variants/${ID}`, { stockQuantity: 1 }]
];

function call(method: string, path: string, body?: unknown) {
  return app.request(path, { method, ...(body === undefined ? {} : json(body)) });
}

describe("admin catalog access", () => {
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

describe("admin catalog validation", () => {
  beforeEach(() => {
    session.role = "admin";
  });

  async function expect422(method: string, path: string, body: unknown) {
    const response = await call(method, path, body);
    expect(response.status).toBe(422);
    const payload = (await response.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("VALIDATION_ERROR");
  }

  it("rejects an invalid category body", async () => {
    await expect422("POST", "/admin/categories", { name: "A" });
    await expect422("POST", "/admin/categories", { name: "Одяг", slug: "Bad Slug" });
    await expect422("PATCH", `/admin/categories/${ID}`, {});
  });

  it("rejects an invalid product body before touching the database", async () => {
    await expect422("POST", "/admin/products", {});
    await expect422("PUT", `/admin/products/${ID}`, { name: "Tote" });
  });

  it("rejects duplicate sku inside one product", async () => {
    const variant = (colorName: string) => ({
      sku: "SAME",
      colorName,
      colorHex: "#000000",
      size: "M",
      stockQuantity: 1
    });
    await expect422("POST", "/admin/products", {
      name: "Tote",
      categoryId: ID,
      basePriceMinor: 100,
      variants: [variant("Black"), variant("White")],
      printAreas: [{ name: "front", widthMm: 100, heightMm: 100 }]
    });
  });

  it("rejects an invalid variant patch", async () => {
    await expect422("PATCH", `/admin/variants/${ID}`, {});
    await expect422("PATCH", `/admin/variants/${ID}`, { stockQuantity: -1 });
  });

  it("rejects invalid list queries", async () => {
    await expect422("GET", "/admin/products?page=0", undefined);
    await expect422("GET", "/admin/categories?includeInactive=maybe", undefined);
  });

  it("answers 404 for ids that are not UUIDs", async () => {
    expect((await call("GET", "/admin/products/not-a-uuid")).status).toBe(404);
    expect((await call("DELETE", "/admin/categories/not-a-uuid")).status).toBe(404);
    expect((await call("PATCH", "/admin/variants/not-a-uuid", { stockQuantity: 1 })).status).toBe(404);
  });
});
