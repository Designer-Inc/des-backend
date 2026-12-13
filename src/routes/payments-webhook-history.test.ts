import { describe, expect, it, vi } from "vitest";

const paymentId = "11111111-1111-4111-8111-111111111111";
const orderId = "22222222-2222-4222-8222-222222222222";

const tables = vi.hoisted(() => ({
  payments: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      order_id: "22222222-2222-4222-8222-222222222222",
      provider: "wayforpay",
      method: "card",
      status: "pending",
      amount_minor: 100,
      currency: "UAH",
      provider_payment_url: null,
      failure_reason: null,
      paid_at: null,
      created_at: "2026-12-01T10:00:00Z"
    }
  ],
  payment_events: [],
  orders: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      order_number: "DZ-3",
      user_id: "33333333-3333-4333-8333-333333333333",
      customer_email: "",
      status: "pending_payment",
      payment_method: "card",
      total_minor: 100,
      currency: "UAH"
    }
  ],
  order_items: [],
  order_status_history: [] as Array<Record<string, unknown>>,
  notifications: [],
  print_jobs: [],
  design_versions: []
}));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => createFakeSupabase(tables),
    anonClient: () => ({})
  };
});

const { app } = await import("../app");

const env = { DEMO_MODE: "true" } as never;

describe("card payment history", () => {
  it("records the payment confirmation when the order becomes paid", async () => {
    const response = await app.request(
      "/webhooks/payments/wayforpay",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: "evt-3",
          paymentId,
          status: "success",
          amountMinor: 100
        })
      },
      env
    );

    expect(response.status).toBe(200);
    expect(tables.order_status_history).toContainEqual(
      expect.objectContaining({
        order_id: orderId,
        from_status: "pending_payment",
        to_status: "paid"
      })
    );
  });
});
