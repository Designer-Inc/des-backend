import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cancelExpiredOrders } from "./scheduled";
import { createFakeSupabase, type Tables } from "./test/fake-supabase";

const now = new Date("2026-12-11T12:00:00Z");
const old = "2026-12-11T10:00:00Z";
const future = "2026-12-12T12:00:00Z";

function order(id: string, method: "card" | "bank_transfer", created: string) {
  return {
    id,
    order_number: `DZ-${id}`,
    user_id: "user-1",
    status: "pending_payment",
    payment_status: "pending",
    payment_method: method,
    created_at: created,
    stock_released_at: null
  };
}

function statuses(tables: Tables): Record<string, unknown> {
  return Object.fromEntries((tables.orders ?? []).map((row) => [row.id, row.status]));
}

describe("expired order cancellation", () => {
  it("cancels unpaid card and overdue bank orders once", async () => {
    const tables: Tables = {
      orders: [
        order("card-old", "card", old),
        order("card-new", "card", "2026-12-11T11:45:00Z"),
        order("bank-old", "bank_transfer", old),
        order("bank-new", "bank_transfer", old)
      ],
      order_items: [{ order_id: "card-old", variant_id: "v1", quantity: 2 }],
      invoices: [
        { id: "inv-old", order_id: "bank-old", status: "issued", due_at: old },
        { id: "inv-new", order_id: "bank-new", status: "issued", due_at: future }
      ],
      order_status_history: [],
      notifications: []
    };
    const fake = createFakeSupabase(tables, {
      rpc: { release_variant_stock: () => true }
    });

    const result = await cancelExpiredOrders(fake as unknown as SupabaseClient, now);

    expect(result).toEqual({ card: 1, bank: 1 });
    expect(statuses(tables)).toMatchObject({
      "card-old": "cancelled",
      "card-new": "pending_payment",
      "bank-old": "cancelled",
      "bank-new": "pending_payment"
    });
    expect(tables.order_status_history).toHaveLength(2);
    expect(tables.notifications).toHaveLength(2);
    expect((tables.invoices ?? [])[0].status).toBe("overdue");
  });
});
