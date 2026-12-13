import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tables } from "../test/fake-supabase";

type AuthResult = { data: Record<string, unknown>; error: { message: string } | null };

const state = vi.hoisted(() => ({
  tables: {} as Tables,
  signUp: null as unknown as ReturnType<typeof vi.fn>,
  createUser: null as unknown as ReturnType<typeof vi.fn>,
  signIn: null as unknown as ReturnType<typeof vi.fn>,
  resetPassword: null as unknown as ReturnType<typeof vi.fn>,
  signOut: null as unknown as ReturnType<typeof vi.fn>
}));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => ({
      ...createFakeSupabase(state.tables),
      auth: { admin: { createUser: state.createUser, signOut: state.signOut } }
    }),
    anonClient: () => ({
      auth: {
        signUp: state.signUp,
        signInWithPassword: state.signIn,
        resetPasswordForEmail: state.resetPassword
      }
    })
  };
});

const { app } = await import("../app");

// oxlint-disable-next-line typescript/no-explicit-any -- loose JSON reads in assertions
const readJson = async (response: Response) => (await response.json()) as any;
const { resetRateLimits } = await import("../middleware/rate-limit");

const USER_ID = "11111111-1111-4111-8111-111111111111";
const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  APP_ORIGIN: "http://localhost:5173",
  COOKIE_SECURE: "false"
};

const registration = {
  email: "new@example.com",
  password: "Secret123",
  fullName: "Олена Тест",
  acceptTerms: true,
  acceptPrivacy: true,
  termsVersion: "2026-11",
  privacyVersion: "2026-11"
};

const session = { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 };

function post(path: string, body: unknown, extraEnv: Record<string, string> = {}, ip = "10.0.0.1") {
  return app.request(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
      body: typeof body === "string" ? body : JSON.stringify(body)
    },
    { ...env, ...extraEnv }
  );
}

const ok = (data: Record<string, unknown>): AuthResult => ({ data, error: null });

beforeEach(() => {
  resetRateLimits();
  state.tables = {
    users: [
      {
        id: USER_ID,
        email: "new@example.com",
        full_name: "Олена Тест",
        phone: null,
        role: "customer",
        status: "active",
        locale: "uk",
        avatar_file_id: null,
        created_at: "2026-12-01T10:00:00Z"
      }
    ],
    legal_acceptances: []
  };
  state.signUp = vi.fn(async () => ok({ user: { id: USER_ID }, session: null }));
  state.createUser = vi.fn(async () => ok({ user: { id: USER_ID } }));
  state.signIn = vi.fn(async () => ok({ user: { id: USER_ID }, session }));
  state.resetPassword = vi.fn(async () => ok({}));
  state.signOut = vi.fn(async () => ({ error: null }));
});

describe("POST /auth/register", () => {
  it("creates an account that waits for email confirmation", async () => {
    const response = await post("/auth/register", registration);
    expect(response.status).toBe(201);
    const body = await readJson(response);
    expect(body).toMatchObject({
      user: { id: USER_ID, email: "new@example.com", role: "customer" },
      requiresEmailConfirmation: true,
      accessToken: null,
      expiresIn: null
    });
    expect(body.permissions).toContain("order:write");
    expect(state.signUp).toHaveBeenCalledOnce();
    expect(state.createUser).not.toHaveBeenCalled();
  });

  it("confirms the account immediately in stub email mode", async () => {
    const response = await post("/auth/register", registration, { AUTH_EMAIL_MODE: "stub" });
    expect(response.status).toBe(201);
    const body = await readJson(response);
    expect(body.requiresEmailConfirmation).toBe(false);
    expect(body.accessToken).toBeNull();
    expect(state.signUp).not.toHaveBeenCalled();
    expect(state.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: "new@example.com", email_confirm: true })
    );
  });

  it("rejects a weak password and missing consents with 422", async () => {
    const response = await post("/auth/register", {
      ...registration,
      password: "nodigits",
      acceptTerms: false
    });
    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    const fields = body.error.details.map((detail: { field: string }) => detail.field);
    expect(fields).toEqual(expect.arrayContaining(["password", "acceptTerms"]));
    expect(state.signUp).not.toHaveBeenCalled();
  });

  it("maps an already registered email to 409", async () => {
    state.signUp = vi.fn(async () => ({ data: {}, error: { message: "User already registered" } }));
    const response = await post("/auth/register", registration);
    expect(response.status).toBe(409);
    expect((await readJson(response)).error.code).toBe("CONFLICT");
  });

  it("returns 400 for malformed JSON", async () => {
    const response = await post("/auth/register", "{not json");
    expect(response.status).toBe(400);
  });
});

describe("POST /auth/login", () => {
  it("returns a session and sets the HttpOnly refresh cookie", async () => {
    const response = await post("/auth/login", { email: "new@example.com", password: "Secret123" });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({
      accessToken: "access-1",
      tokenType: "Bearer",
      expiresIn: 3600,
      user: { id: USER_ID }
    });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("refresh_token=refresh-1");
    expect(cookie).toContain("HttpOnly");
  });

  it("returns 401 for wrong credentials without a cookie", async () => {
    state.signIn = vi.fn(async () => ({ data: { user: null, session: null }, error: { message: "Invalid login" } }));
    const response = await post("/auth/login", { email: "new@example.com", password: "wrong" });
    expect(response.status).toBe(401);
    expect((await readJson(response)).error.code).toBe("UNAUTHORIZED");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects an invalid email with 422", async () => {
    const response = await post("/auth/login", { email: "nope", password: "x" });
    expect(response.status).toBe(422);
    expect(state.signIn).not.toHaveBeenCalled();
  });

  it("rate limits the 11th attempt per IP within a minute", async () => {
    const attempt = (ip: string) => post("/auth/login", { email: "new@example.com", password: "Secret123" }, {}, ip);
    for (let index = 0; index < 10; index += 1) {
      expect((await attempt("10.0.0.9")).status).toBe(200);
    }
    const blocked = await attempt("10.0.0.9");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    const body = await readJson(blocked);
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.requestId).toBeTruthy();
    expect((await attempt("10.0.0.10")).status).toBe(200);
  });
});

describe("POST /auth/password/forgot", () => {
  it("answers 204 and asks Supabase to send the reset link", async () => {
    const response = await post("/auth/password/forgot", { email: "new@example.com" });
    expect(response.status).toBe(204);
    expect(state.resetPassword).toHaveBeenCalledWith("new@example.com", {
      redirectTo: "http://localhost:5173/reset-password"
    });
  });

  it("still answers 204 when the provider fails, so accounts do not leak", async () => {
    state.resetPassword = vi.fn(async () => ({ data: {}, error: { message: "smtp down" } }));
    const response = await post("/auth/password/forgot", { email: "ghost@example.com" });
    expect(response.status).toBe(204);
  });

  it("rejects an invalid email with 422", async () => {
    const response = await post("/auth/password/forgot", { email: "not-an-email" });
    expect(response.status).toBe(422);
    expect(state.resetPassword).not.toHaveBeenCalled();
  });

  it("rate limits forgot-password separately from login", async () => {
    for (let index = 0; index < 10; index += 1) {
      await post("/auth/password/forgot", { email: "new@example.com" }, {}, "10.0.0.7");
    }
    expect((await post("/auth/password/forgot", { email: "new@example.com" }, {}, "10.0.0.7")).status).toBe(429);
    expect(
      (await post("/auth/login", { email: "new@example.com", password: "Secret123" }, {}, "10.0.0.7")).status
    ).toBe(200);
  });
});

describe("POST /auth/logout", () => {
  it("revokes the session and clears the refresh cookie", async () => {
    const response = await app.request(
      "/auth/logout",
      { method: "POST", headers: { Authorization: "Bearer access-1" } },
      env
    );
    expect(response.status).toBe(204);
    expect(state.signOut).toHaveBeenCalledWith("access-1", "local");
    expect(response.headers.get("set-cookie")).toMatch(/refresh_token=;.*Max-Age=0/);
  });
});
