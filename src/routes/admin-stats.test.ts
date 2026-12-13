import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

const session = vi.hoisted(() => ({ role: null as string | null }));
const state = vi.hoisted(() => ({ stats: null as unknown, rpcArgs: null as unknown }));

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

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () =>
      createFakeSupabase(
        {},
        {
          rpc: {
            admin_stats: (args) => {
              state.rpcArgs = args;
              return state.stats;
            }
          }
        }
      )
  };
});

const { app } = await import("../app");

// oxlint-disable-next-line typescript/no-explicit-any -- loose JSON reads in assertions
const readJson = async (response: Response) => (await response.json()) as any;

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service"
};

const sample = {
  ordersToday: 2,
  ordersMonth: 14,
  revenueMonthMinor: 1_250_000,
  aovMinor: 89_286,
  pendingModerationDesigns: 3,
  pendingModerationOrders: 1,
  printJobsQueued: 2,
  printJobsFailed: 0,
  lowStockVariants: 4,
  topProducts: [{ id: "p1", name: "Classic T-shirt", orders: 9 }],
  topDesigns: [{ id: "d1", title: "Minimal Black", orders: 5 }]
};

const get = (path: string) => app.request(path, {}, env);

beforeEach(() => {
  session.role = null;
  state.stats = sample;
  state.rpcArgs = null;
});

describe("GET /admin/stats", () => {
  it("requires authentication", async () => {
    expect((await get("/admin/stats")).status).toBe(401);
  });

  it.each(["customer", "moderator"])("forbids %s", async (role) => {
    session.role = role;
    const response = await get("/admin/stats");
    expect(response.status).toBe(403);
    expect((await readJson(response)).error.code).toBe("FORBIDDEN");
  });

  it("returns the dashboard shape for an admin", async () => {
    session.role = "admin";
    const response = await get("/admin/stats");
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toEqual(sample);
    for (const key of ["ordersToday", "revenueMonthMinor", "aovMinor", "lowStockVariants"]) {
      expect(Number.isInteger(body[key])).toBe(true);
    }
    expect(state.rpcArgs).toEqual({ p_from: null, p_to: null, p_low_stock: 5 });
  });

  it("passes the period to the SQL function", async () => {
    session.role = "super_admin";
    const response = await get("/admin/stats?from=2026-12-01&to=2026-12-13");
    expect(response.status).toBe(200);
    expect(state.rpcArgs).toMatchObject({ p_from: "2026-12-01", p_to: "2026-12-13" });
  });

  it("rejects a reversed period with 422", async () => {
    session.role = "admin";
    const response = await get("/admin/stats?from=2026-12-13&to=2026-12-01");
    expect(response.status).toBe(422);
  });

  it("fails with 500 when the SQL result drifts from the contract", async () => {
    session.role = "admin";
    state.stats = { ...sample, aovMinor: "a lot" };
    const response = await get("/admin/stats");
    expect(response.status).toBe(500);
    expect((await readJson(response)).error.code).toBe("INTERNAL_ERROR");
  });
});
