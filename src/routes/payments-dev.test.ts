import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";
import type { Tables } from "../test/fake-supabase";

const session = vi.hoisted(() => ({ role: null as string | null, id: "owner" }));
const state = vi.hoisted(() => ({ tables: {} as Tables }));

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
      c.set("user", { id: session.id, role: session.role } as Partial<PublicUser>);
      await next();
    }
  };
});

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return { adminClient: () => createFakeSupabase(state.tables) };
});

const { app } = await import("../app");

const env = { DEMO_MODE: "true", EMAIL_PROVIDER: "console" };
const ORDER = "11111111-1111-4111-8111-111111111111";
const PAYMENT = "22222222-2222-4222-8222-222222222222";

function complete(status: "success" | "failed" = "success", paymentId = PAYMENT) {
  return app.request(
    `/dev/payments/${paymentId}/complete`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    },
    env
  );
}

beforeEach(() => {
  session.role = null;
  session.id = "owner";
  state.tables = {
    orders: [
      {
        id: ORDER,
        user_id: "owner",
        order_number: "DZ-20261213-AAAA1111",
        customer_email: "",
        status: "pending_payment",
        payment_method: "card",
        total_minor: 50000,
        currency: "UAH"
      }
    ],
    payments: [
      {
        id: PAYMENT,
        order_id: ORDER,
        provider: "stub",
        method: "card",
        status: "pending",
        amount_minor: 50000,
        currency: "UAH"
      }
    ],
    order_items: [],
    notifications: [],
    users: []
  };
});

describe("POST /dev/payments/:paymentId/complete", () => {
  it("requires an access token", async () => {
    const response = await complete();
    expect(response.status).toBe(401);
    expect(state.tables.payments![0]!.status).toBe("pending");
  });

  it("hides another user's payment", async () => {
    session.role = "customer";
    session.id = "stranger";
    const response = await complete();
    expect(response.status).toBe(404);
    expect(state.tables.payments![0]!.status).toBe("pending");
  });

  it("hides the payment from a moderator who is not the owner", async () => {
    session.role = "moderator";
    session.id = "moderator";
    expect((await complete()).status).toBe(404);
  });

  it("returns 404 for a malformed payment id", async () => {
    session.role = "customer";
    expect((await complete("success", "not-a-uuid")).status).toBe(404);
  });

  it("lets the order owner settle the demo payment", async () => {
    session.role = "customer";
    const response = await complete();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(state.tables.payments![0]!.status).toBe("success");
  });

  it("lets the owner decline the demo payment", async () => {
    session.role = "customer";
    expect((await complete("failed")).status).toBe(200);
    expect(state.tables.payments![0]!.status).toBe("failed");
  });

  it("lets an admin settle any demo payment", async () => {
    session.role = "admin";
    session.id = "admin";
    const response = await complete();
    expect(response.status).toBe(200);
    expect(state.tables.payments![0]!.status).toBe("success");
  });

  it("stays hidden outside DEMO_MODE even for the owner", async () => {
    session.role = "customer";
    const response = await app.request(
      `/dev/payments/${PAYMENT}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "success" })
      },
      { ...env, DEMO_MODE: "false" }
    );
    expect(response.status).toBe(404);
  });
});
