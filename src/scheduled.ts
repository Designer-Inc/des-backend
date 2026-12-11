import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { adminClient } from "./lib/supabase";

const CARD_TIMEOUT_MS = 30 * 60 * 1000;

interface ExpiringOrder {
  id: string;
  order_number: string;
  user_id: string;
}

async function releaseStock(admin: SupabaseClient, orderId: string): Promise<void> {
  const { data: released, error } = await admin
    .from("orders")
    .update({ stock_released_at: new Date().toISOString() })
    .eq("id", orderId)
    .is("stock_released_at", null)
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("Failed to mark stock released", error);
    return;
  }
  if (!released) return;

  const { data: items } = await admin
    .from("order_items")
    .select("variant_id,quantity")
    .eq("order_id", orderId);
  for (const item of (items ?? []) as Array<{ variant_id: string; quantity: number }>) {
    const { error: rpcError } = await admin.rpc("release_variant_stock", {
      p_variant_id: item.variant_id,
      p_quantity: item.quantity
    });
    if (rpcError) console.error("Failed to release variant stock", rpcError);
  }
}

async function cancelOrder(
  admin: SupabaseClient,
  order: ExpiringOrder,
  reason: string
): Promise<boolean> {
  const { data: moved, error } = await admin
    .from("orders")
    .update({
      status: "cancelled",
      payment_status: "failed",
      cancellation_reason: reason
    })
    .eq("id", order.id)
    .eq("status", "pending_payment")
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("Failed to cancel expired order", error);
    return false;
  }
  if (!moved) return false;

  await releaseStock(admin, order.id);
  await admin.from("order_status_history").insert({
    order_id: order.id,
    from_status: "pending_payment",
    to_status: "cancelled",
    note: reason
  });
  await admin.from("notifications").insert({
    user_id: order.user_id,
    type: "order_status",
    title: "Замовлення скасовано",
    body: `Замовлення ${order.order_number} скасовано: ${reason}`,
    data: { orderId: order.id }
  });
  return true;
}

/**
 * Скасовує карткові замовлення без оплати через 30 хвилин і банківські
 * після due_at рахунку (PRODUCT_SPEC 5.1). Повертає кількість скасувань.
 */
export async function cancelExpiredOrders(
  admin: SupabaseClient,
  now = new Date()
): Promise<{ card: number; bank: number }> {
  const cutoff = new Date(now.getTime() - CARD_TIMEOUT_MS).toISOString();
  const { data: cardOrders, error: cardError } = await admin
    .from("orders")
    .select("id,order_number,user_id")
    .eq("status", "pending_payment")
    .eq("payment_method", "card")
    .lt("created_at", cutoff)
    .limit(100);
  if (cardError) console.error("Failed to load expired card orders", cardError);

  let card = 0;
  for (const order of (cardOrders ?? []) as ExpiringOrder[]) {
    if (await cancelOrder(admin, order, "Оплата не надійшла протягом 30 хвилин")) card += 1;
  }

  const nowIso = now.toISOString();
  const { data: invoices, error: invoiceError } = await admin
    .from("invoices")
    .select("id,order_id")
    .in("status", ["issued", "overdue"])
    .lt("due_at", nowIso)
    .limit(100);
  if (invoiceError) console.error("Failed to load overdue invoices", invoiceError);

  let bank = 0;
  for (const invoice of (invoices ?? []) as Array<{ id: string; order_id: string }>) {
    await admin.from("invoices").update({ status: "overdue" }).eq("id", invoice.id);
    const { data: order } = await admin
      .from("orders")
      .select("id,order_number,user_id")
      .eq("id", invoice.order_id)
      .eq("status", "pending_payment")
      .maybeSingle();
    if (order && (await cancelOrder(admin, order as ExpiringOrder, "Рахунок не оплачено вчасно"))) {
      bank += 1;
    }
  }

  return { card, bank };
}

export async function scheduled(
  _controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext
): Promise<void> {
  const result = await cancelExpiredOrders(adminClient(env));
  if (result.card > 0 || result.bank > 0) {
    console.log("Cancelled expired orders", result);
  }
}
