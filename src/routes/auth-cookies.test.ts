import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tables } from "../test/fake-supabase";

const state = vi.hoisted(() => ({
  tables: {} as Tables,
  refreshFails: false
}));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const session = { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 };

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => ({
      ...createFakeSupabase(state.tables),
      auth: { admin: { signOut: async () => ({ error: null }) } }
    }),
    anonClient: () => ({
      auth: {
        signInWithPassword: async () => ({ data: { user: { id: USER_ID }, session }, error: null }),
        refreshSession: async () =>
          state.refreshFails
            ? { data: { session: null }, error: { message: "expired" } }
            : { data: { session: { ...session, refresh_token: "refresh-2" } }, error: null }
      }
    })
  };
});

const { app } = await import("../app");
const { resetRateLimits } = await import("../middleware/rate-limit");

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  COOKIE_SECURE: "true",
  COOKIE_PATH: "/api/auth"
};

function post(path: string, init: { body?: unknown; cookie?: string } = {}) {
  return app.request(
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(init.cookie ? { Cookie: init.cookie } : {})
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
    },
    env
  );
}

function cookie(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
}

beforeEach(() => {
  resetRateLimits();
  state.refreshFails = false;
  state.tables = {
    users: [
      {
        id: USER_ID,
        email: "user@example.com",
        full_name: "Тест",
        phone: null,
        role: "customer",
        status: "active",
        locale: "uk",
        avatar_file_id: null,
        created_at: "2026-12-01T10:00:00Z"
      }
    ]
  };
});

describe("des_session hint cookie", () => {
  it("is set next to the refresh cookie on login", async () => {
    const response = await post("/auth/login", {
      body: { email: "user@example.com", password: "Secret123" }
    });
    expect(response.status).toBe(200);

    const refresh = cookie(response, "refresh_token");
    expect(refresh).toContain("HttpOnly");
    expect(refresh).toContain("Path=/api/auth");

    const hint = cookie(response, "des_session");
    expect(hint).toBeDefined();
    expect(hint).toMatch(/^des_session=1;/);
    expect(hint).toContain("Max-Age=604800");
    expect(hint).toContain("Path=/");
    expect(hint).not.toContain("Path=/api");
    expect(hint).toContain("Secure");
    expect(hint).toContain("SameSite=Lax");
    expect(hint).not.toContain("HttpOnly");
  });

  it("is renewed on a successful refresh", async () => {
    const response = await post("/auth/refresh", { cookie: "refresh_token=refresh-1" });
    expect(response.status).toBe(200);
    expect(cookie(response, "refresh_token")).toMatch(/^refresh_token=refresh-2;/);
    expect(cookie(response, "des_session")).toMatch(/^des_session=1;.*Max-Age=604800/);
  });

  it("is cleared on logout", async () => {
    const response = await post("/auth/logout", { cookie: "refresh_token=refresh-1; des_session=1" });
    expect(response.status).toBe(204);
    expect(cookie(response, "refresh_token")).toMatch(/Max-Age=0/);
    const hint = cookie(response, "des_session");
    expect(hint).toMatch(/^des_session=;.*Max-Age=0/);
    expect(hint).toContain("Path=/");
  });

  it("is cleared when the refresh token is rejected", async () => {
    state.refreshFails = true;
    const response = await post("/auth/refresh", { cookie: "refresh_token=old; des_session=1" });
    expect(response.status).toBe(401);
    expect(cookie(response, "des_session")).toMatch(/Max-Age=0/);
  });

  it("is cleared when the refresh cookie is already gone", async () => {
    const response = await post("/auth/refresh", { cookie: "des_session=1" });
    expect(response.status).toBe(401);
    expect(cookie(response, "des_session")).toMatch(/Max-Age=0/);
  });
});
