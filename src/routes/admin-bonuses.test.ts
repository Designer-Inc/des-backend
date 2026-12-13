import { describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

const bonusId = "11111111-1111-4111-8111-111111111111";

vi.mock("../middleware/auth", async () => {
  const actual = await vi.importActual<typeof import("../middleware/auth")>(
    "../middleware/auth"
  );
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      c.set("user", { id: "admin-1", role: "admin" } as Partial<PublicUser>);
      await next();
    }
  };
});

const tables = vi.hoisted(() => ({
  author_bonuses: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      order_item_id: "22222222-2222-4222-8222-222222222222",
      author_id: "33333333-3333-4333-8333-333333333333",
      design_id: "44444444-4444-4444-8444-444444444444",
      amount_minor: 1500,
      percent: "10.00",
      status: "accrued",
      created_at: "2026-12-01T10:00:00Z",
      paid_at: null
    }
  ],
  users: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      full_name: "Максим",
      email: "m@example.com"
    }
  ],
  designs: [
    { id: "44444444-4444-4444-8444-444444444444", title: "Соняшник" }
  ],
  order_items: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      order_id: "55555555-5555-4555-8555-555555555555"
    }
  ],
  orders: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      order_number: "DZ-20261201-00000001"
    }
  ],
  notifications: [] as Record<string, unknown>[],
  audit_logs: [] as Record<string, unknown>[]
}));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => createFakeSupabase(tables),
    anonClient: () => ({})
  };
});

const { app } = await import("../app");

const env = {} as never;

describe("POST /admin/author-bonuses/{id}/mark-paid", () => {
  it("marks the bonus paid and notifies the author with a schema-valid type", async () => {
    const response = await app.request(
      `/admin/author-bonuses/${bonusId}/mark-paid`,
      { method: "POST" },
      env
    );
    expect(response.status).toBe(200);

    expect(tables.author_bonuses[0].status).toBe("paid");
    expect(tables.notifications).toHaveLength(1);
    expect(tables.notifications[0]).toMatchObject({
      user_id: "33333333-3333-4333-8333-333333333333",
      type: "payment"
    });
  });
});
