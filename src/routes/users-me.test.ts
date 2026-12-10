import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

const session = vi.hoisted(() => ({ role: null as string | null }));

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

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service"
};

const company = {
  companyName: "ТОВ Принт",
  legalName: "Товариство з обмеженою відповідальністю Принт",
  taxId: "12345678",
  iban: "UA213223130000026007233566001",
  bankName: "Монобанк",
  legalAddress: "м. Київ, вул. Хрещатик, 1",
  contactName: "Андрій Коваль",
  contactPhone: "+380501112233",
  contactEmail: "andrii@example.com"
};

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

describe("/users/me author and company endpoints", () => {
  beforeEach(() => {
    session.role = null;
  });

  it.each([
    ["GET", "/users/me/stats"],
    ["GET", "/users/me/earnings"],
    ["GET", "/users/me/company"],
    ["PUT", "/users/me/company", company],
    ["DELETE", "/users/me"]
  ] as [string, string, unknown?][])("rejects anonymous %s %s", async (method, path, body) => {
    expect((await call(method, path, body)).status).toBe(401);
  });

  it("validates the company body before touching the database", async () => {
    session.role = "customer";
    for (const bad of [{}, { ...company, taxId: "1" }, { ...company, iban: "UA12" }, { ...company, contactEmail: "x" }]) {
      const response = await call("PUT", "/users/me/company", bad);
      expect(response.status).toBe(422);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects a non-JSON company body", async () => {
    session.role = "customer";
    const response = await app.request(
      "/users/me/company",
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{oops" },
      env
    );
    expect(response.status).toBe(400);
  });
});
