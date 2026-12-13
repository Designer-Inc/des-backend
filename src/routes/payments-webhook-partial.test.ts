import { describe, expect, it, vi } from "vitest";

const paymentId = "11111111-1111-4111-8111-111111111111";

const tables = vi.hoisted(() => ({
  payments: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      order_id: "22222222-2222-4222-8222-222222222222",
      provider: "wayforpay",
      method: "card",
      status: "success",
      amount_minor: 100,
      currency: "UAH",
      provider_payment_url: null,
      failure_reason: null,
      paid_at: "2026-12-01T10:00:00Z",
      created_at: "2026-12-01T10:00:00Z"
    }
  ],
  payment_events: [
    {
      payment_id: "11111111-1111-4111-8111-111111111111",
      provider: "wayforpay",
      event_id: "evt-2",
      status: "failed",
      error: "order settlement failed",
      payload: {},
      processed_at: "2026-12-01T10:00:00Z"
    }
  ],
  orders: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      order_number: "DZ-2",
      user_id: "33333333-3333-4333-8333-333333333333",
      customer_email: "",
      status: "paid",
      payment_method: "card",
      total_minor: 100,
      currency: "UAH"
    }
  ],
  order_items: [],
  order_status_history: [],
  notifications: [],
  print_jobs: [],
  design_versions: []
}));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () =>
      createFakeSupabase(tables, {
        insertError: {
          payment_events: { code: "23505", message: "duplicate event" }
        }
      }),
    anonClient: () => ({})
  };
});

const { app } = await import("../app");

const env = { DEMO_MODE: "true" } as never;

describe("payment webhook partial settlement", () => {
  it("finishes order settlement when the payment is already successful", async () => {
    const response = await app.request(
      "/webhooks/payments/wayforpay",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: "evt-2",
          paymentId,
          status: "success",
          amountMinor: 100
        })
      },
      env
    );

    expect(response.status).toBe(200);
    expect(tables.orders[0].status).toBe("in_production");
    expect(tables.payment_events[0].status).toBe("processed");
  });
});
