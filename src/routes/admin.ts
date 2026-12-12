import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { sendUserEmail } from "../lib/email";
import { AppError } from "../lib/errors";
import { refundPayment } from "../lib/payment";
import { runIdempotent } from "../lib/idempotency";
import { canTransition } from "../lib/order-status";
import { ensurePrintJob } from "../lib/print-jobs";
import { createDemoShipment, mapShipment, type ShipmentRow } from "../lib/shipment";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth, requireRole } from "../middleware/auth";
import { applyPaidOrder } from "./payments";

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      "pending_payment",
      "paid",
      "on_moderation",
      "in_production",
      "ready_to_ship",
      "shipped",
      "delivered",
      "cancelled",
      "refunded"
    ])
    .optional(),
  q: z.string().trim().max(100).optional()
});

const markPaidSchema = z.object({
  note: z.string().min(3).max(500),
  paidAt: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), "invalid date-time")
    .nullish()
});

const statusSchema = z.object({
  status: z.enum([
    "pending_payment",
    "paid",
    "on_moderation",
    "in_production",
    "ready_to_ship",
    "shipped",
    "delivered",
    "cancelled",
    "refunded"
  ]),
  note: z.string().min(3).max(500)
});

const shipmentSchema = z.object({
  recipientName: z.string().trim().min(1).max(200),
  recipientPhone: z.string().trim().min(3).max(30),
  cityId: z.string().min(1).max(100),
  warehouseId: z.string().min(1).max(100),
  payerType: z.enum(["recipient", "sender"]).default("recipient"),
  description: z.string().max(200).optional()
});

const refundSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  amountMinor: z.number().int().min(1).nullish()
});

export interface OrderRow {
  id: string;
  order_number: string;
  user_id: string;
  status: string;
  payment_status: string;
  payment_method: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  customer_note: string | null;
  delivery_city_id: string;
  delivery_city_name: string;
  delivery_warehouse_id: string;
  delivery_warehouse_name: string;
  delivery_recipient_name: string;
  delivery_recipient_phone: string;
  delivery_cost_minor: number;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  currency: string;
  cancellation_reason: string | null;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
  stock_released_at: string | null;
}

interface OrderItemRow {
  id: string;
  position: number;
  product_id: string;
  variant_id: string;
  design_id: string | null;
  design_version_id: string | null;
  product_name: string;
  variant_name: string;
  unit_price_minor: number;
  quantity: number;
  discount_percent: number | string;
  line_subtotal_minor: number;
  line_discount_minor: number;
  line_total_minor: number;
  is_sample: boolean;
  personalization_list_id: string | null;
  author_bonus_minor: number;
}

interface PrintJobRow {
  id: string;
  order_id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export function mapSummary(row: OrderRow, itemCount: number) {
  return {
    id: row.id,
    orderNumber: row.order_number,
    status: row.status,
    paymentStatus: row.payment_status,
    paymentMethod: row.payment_method,
    totalMinor: row.total_minor,
    currency: row.currency,
    itemCount,
    previewUrl: null,
    createdAt: row.created_at
  };
}

function mapItem(row: OrderItemRow) {
  return {
    id: row.id,
    position: row.position,
    productId: row.product_id,
    variantId: row.variant_id,
    designId: row.design_id,
    designVersionId: row.design_version_id,
    productName: row.product_name,
    variantName: row.variant_name,
    unitPriceMinor: row.unit_price_minor,
    quantity: row.quantity,
    discountPercent: Number(row.discount_percent),
    lineSubtotalMinor: row.line_subtotal_minor,
    lineDiscountMinor: row.line_discount_minor,
    lineTotalMinor: row.line_total_minor,
    isSample: row.is_sample,
    personalizationListId: row.personalization_list_id,
    authorBonusMinor: row.author_bonus_minor
  };
}

export async function loadAdminOrder(admin: SupabaseClient, orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load admin order", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load order");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }

  const order = data as unknown as OrderRow;
  const [items, payment, invoice, shipment, history, user, jobs] = await Promise.all([
    admin
      .from("order_items")
      .select("*")
      .eq("order_id", order.id)
      .order("position", { ascending: true }),
    admin
      .from("payments")
      .select("*")
      .eq("order_id", order.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from("invoices").select("*").eq("order_id", order.id).maybeSingle(),
    admin.from("shipments").select("*").eq("order_id", order.id).maybeSingle(),
    admin
      .from("order_status_history")
      .select("from_status,to_status,note,created_at")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true }),
    admin.from("users").select("id,full_name").eq("id", order.user_id).maybeSingle(),
    admin
      .from("print_jobs")
      .select("*")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true })
  ]);

  if (items.error) {
    console.error("Failed to load admin order items", items.error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load order");
  }

  const itemsRows = (items.data ?? []) as unknown as OrderItemRow[];
  const paymentRow = payment.data as unknown as {
    id: string;
    order_id: string;
    provider: string;
    method: string;
    status: string;
    amount_minor: number;
    currency: string;
    provider_payment_url: string | null;
    failure_reason: string | null;
    paid_at: string | null;
    created_at: string;
  } | null;
  const invoiceRow = invoice.data as unknown as {
    id: string;
    order_id: string;
    number: string;
    status: string;
    total_minor: number;
    currency: string;
    issued_at: string;
    due_at: string;
    paid_at: string | null;
    pdf_file_id: string | null;
  } | null;
  const shipmentRow = shipment.data as unknown as {
    id: string;
    order_id: string;
    provider: string;
    tracking_number: string;
    status: string;
    shipped_at: string | null;
    delivered_at: string | null;
    created_at: string;
  } | null;
  const historyRows = (history.data ?? []) as unknown as Array<{
    from_status: string | null;
    to_status: string;
    note: string | null;
    created_at: string;
  }>;
  const userRow = user.data as unknown as { id: string; full_name: string } | null;

  return {
    ...mapSummary(order, itemsRows.length),
    items: itemsRows.map(mapItem),
    customer: {
      name: order.customer_name,
      email: order.customer_email,
      phone: order.customer_phone
    },
    delivery: {
      cityId: order.delivery_city_id,
      cityName: order.delivery_city_name,
      warehouseId: order.delivery_warehouse_id,
      warehouseName: order.delivery_warehouse_name,
      recipientName: order.delivery_recipient_name,
      recipientPhone: order.delivery_recipient_phone
    },
    customerNote: order.customer_note,
    cancellationReason: order.cancellation_reason,
    payment: paymentRow
      ? {
          id: paymentRow.id,
          orderId: paymentRow.order_id,
          provider: paymentRow.provider,
          method: paymentRow.method,
          status: paymentRow.status,
          amountMinor: paymentRow.amount_minor,
          currency: paymentRow.currency,
          paymentUrl: paymentRow.provider_payment_url,
          failureReason: paymentRow.failure_reason,
          paidAt: paymentRow.paid_at,
          createdAt: paymentRow.created_at
        }
      : null,
    invoice: invoiceRow
      ? {
          id: invoiceRow.id,
          orderId: invoiceRow.order_id,
          number: invoiceRow.number,
          status: invoiceRow.status,
          totalMinor: invoiceRow.total_minor,
          currency: invoiceRow.currency,
          issuedAt: invoiceRow.issued_at,
          dueAt: invoiceRow.due_at,
          paidAt: invoiceRow.paid_at,
          pdfUrl: invoiceRow.pdf_file_id ? `/api/files/${invoiceRow.pdf_file_id}` : null
        }
      : null,
    shipment: shipmentRow
      ? {
          id: shipmentRow.id,
          orderId: shipmentRow.order_id,
          provider: shipmentRow.provider,
          trackingNumber: shipmentRow.tracking_number,
          status: shipmentRow.status,
          shippedAt: shipmentRow.shipped_at,
          deliveredAt: shipmentRow.delivered_at,
          createdAt: shipmentRow.created_at
        }
      : null,
    timeline:
      historyRows.length > 0
        ? historyRows.map((event) => ({
            fromStatus: event.from_status ?? undefined,
            toStatus: event.to_status,
            at: event.created_at,
            note: event.note ?? undefined
          }))
        : [{ toStatus: order.status, at: order.created_at }],
    user: userRow
      ? { id: userRow.id, fullName: userRow.full_name, avatarUrl: null }
      : { id: order.user_id, fullName: order.customer_name, avatarUrl: null },
    printJobs: ((jobs.data ?? []) as unknown as PrintJobRow[]).map((job) => ({
      id: job.id,
      orderId: job.order_id,
      status: job.status,
      attempts: job.attempts,
      lastError: job.last_error,
      queuedAt: job.queued_at,
      startedAt: job.started_at,
      completedAt: job.completed_at,
      createdAt: job.created_at
    }))
  };
}

async function releaseOrderStock(admin: SupabaseClient, orderId: string) {
  const { data: released, error } = await admin
    .from("orders")
    .update({ stock_released_at: new Date().toISOString() })
    .eq("id", orderId)
    .is("stock_released_at", null)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Failed to mark stock released", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to release stock");
  }
  if (!released) return;

  const { data: items } = await admin
    .from("order_items")
    .select("variant_id,quantity")
    .eq("order_id", orderId);

  for (const item of (items ?? []) as Array<{
    variant_id: string;
    quantity: number;
  }>) {
    const { error: rpcError } = await admin.rpc("release_variant_stock", {
      p_variant_id: item.variant_id,
      p_quantity: item.quantity
    });
    if (rpcError) {
      console.error("Failed to release variant stock", rpcError);
    }
  }
}

/**
 * Side effects of a refund (PRODUCT_SPEC 5.4) once the order is already
 * `refunded`: payment, author bonuses, design counters and stock.
 *
 * shortcut: the demo provider has no money to return, so the refund is a local
 * status change; the LiqPay `refund` call belongs here with sandbox keys.
 */
export async function applyRefund(admin: SupabaseClient, orderId: string, env?: Env) {
  const now = new Date().toISOString();
  const { data: successful } = await admin
    .from("payments")
    .select("provider,provider_transaction_id,amount_minor,currency")
    .eq("order_id", orderId)
    .eq("status", "success");
  if (env) {
    for (const payment of (successful ?? []) as Array<{
      provider: string;
      provider_transaction_id: string | null;
      amount_minor: number;
      currency: string;
    }>) {
      try {
        await refundPayment(env, payment);
      } catch (refundError) {
        // Статус замовлення вже змінено; збій провайдера лишаємо в лозі для ручного доопрацювання.
        console.error("Payment provider refund failed", refundError);
      }
    }
  }

  const { error: paymentError } = await admin
    .from("payments")
    .update({ status: "refunded", refunded_at: now })
    .eq("order_id", orderId)
    .eq("status", "success");
  if (paymentError) {
    console.error("Failed to mark payment refunded", paymentError);
  }

  const { data: items, error: itemsError } = await admin
    .from("order_items")
    .select("id,design_id")
    .eq("order_id", orderId);
  if (itemsError) {
    console.error("Failed to load refunded order items", itemsError);
  }
  const rows = (items ?? []) as Array<{ id: string; design_id: string | null }>;

  if (rows.length > 0) {
    const { error: bonusError } = await admin
      .from("author_bonuses")
      .update({ status: "void" })
      .in("order_item_id", rows.map((row) => row.id))
      .eq("status", "accrued");
    if (bonusError) {
      console.error("Failed to void author bonuses", bonusError);
    }
  }

  const designIds = [
    ...new Set(rows.map((row) => row.design_id).filter(Boolean))
  ] as string[];
  for (const designId of designIds) {
    const { error } = await admin.rpc("decrement_design_order_count", {
      p_design_id: designId
    });
    if (error) console.error("Failed to decrement design order count", error);
  }

  await releaseOrderStock(admin, orderId);
}

export const admin = new Hono<AppEnv>();

admin.use("/admin/*", requireAuth, requireRole("admin", "super_admin"));

admin.get("/admin/orders", async (c) => {
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid admin order query");
  }
  const { page, limit, status, q } = parsed.data;
  const adminDb = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = adminDb.from("orders").select("*", { count: "exact" });
  if (status) query = query.eq("status", status);
  if (q) {
    const escaped = q.replace(/[\\%_,()]/g, "\\$&");
    query = query.or(
      `order_number.ilike.%${escaped}%,customer_name.ilike.%${escaped}%,customer_email.ilike.%${escaped}%`
    );
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list admin orders", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list orders");
  }

  const rows = (data ?? []) as unknown as OrderRow[];
  const counts = new Map<string, number>();
  if (rows.length > 0) {
    const { data: items, error: itemsError } = await adminDb
      .from("order_items")
      .select("order_id")
      .in("order_id", rows.map((row) => row.id));
    if (itemsError) {
      console.error("Failed to count admin order items", itemsError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to list orders");
    }
    for (const item of (items ?? []) as Array<{ order_id: string }>) {
      counts.set(item.order_id, (counts.get(item.order_id) ?? 0) + 1);
    }
  }

  const total = count ?? 0;
  return c.json({
    items: rows.map((row) => mapSummary(row, counts.get(row.id) ?? 0)),
    page,
    limit,
    total,
    hasMore: from + rows.length < total
  });
});

admin.get("/admin/orders/:orderId", async (c) => {
  return c.json(await loadAdminOrder(adminClient(c.env), c.req.param("orderId")));
});

admin.post("/admin/orders/:orderId/mark-paid", async (c) => {
  const body = await parseJson(c, markPaidSchema);
  const actor = c.get("user");
  const adminDb = adminClient(c.env);
  const orderId = c.req.param("orderId");

  const { data, error } = await adminDb
    .from("orders")
    .select("id,status,user_id,order_number")
    .eq("id", orderId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load order for mark-paid", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to mark order paid");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }

  const current = data as unknown as {
    id: string;
    status: string;
    user_id: string;
    order_number: string;
  };
  const { data: updated, error: updateError } = await adminDb
    .from("orders")
    .update({
      status: "paid",
      payment_status: "success",
      paid_at: body.paidAt ?? new Date().toISOString()
    })
    .eq("id", orderId)
    .eq("status", "pending_payment")
    .select("id")
    .maybeSingle();

  if (updateError) {
    console.error("Failed to mark order paid", updateError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to mark order paid");
  }
  if (!updated) {
    throw new AppError(
      409,
      "INVALID_STATUS_TRANSITION",
      "Підтвердити оплату можна лише для замовлення без оплати"
    );
  }

  await adminDb.from("order_status_history").insert({
    order_id: orderId,
    from_status: current.status,
    to_status: "paid",
    changed_by: actor.id,
    note: body.note
  });

  const { error: invoiceError } = await adminDb
    .from("invoices")
    .update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("order_id", orderId)
    .eq("status", "issued");
  if (invoiceError) console.error("Failed to mark invoice paid", invoiceError);

  // Банківський переказ не проходить через card webhook, тому повний набір
  // побічних ефектів оплати запускаємо тут (PRODUCT_SPEC 5.4).
  await applyPaidOrder(adminDb, current, null);

  return c.json(await loadAdminOrder(adminDb, orderId));
});

admin.patch("/admin/orders/:orderId/status", async (c) => {
  const body = await parseJson(c, statusSchema);
  const actor = c.get("user");
  const adminDb = adminClient(c.env);
  const orderId = c.req.param("orderId");

  const { data, error } = await adminDb
    .from("orders")
    .select("id,status")
    .eq("id", orderId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load order status", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update order");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }

  const current = data as unknown as { id: string; status: string };
  if (!canTransition(current.status, body.status)) {
    throw new AppError(
      409,
      "INVALID_STATUS_TRANSITION",
      `Перехід ${current.status} → ${body.status} недозволений`
    );
  }

  const patch: Record<string, unknown> = { status: body.status };
  if (body.status === "cancelled") patch.cancellation_reason = body.note;
  if (body.status === "refunded") {
    patch.refunded_at = new Date().toISOString();
    patch.payment_status = "refunded";
  }

  const { error: updateError } = await adminDb
    .from("orders")
    .update(patch)
    .eq("id", orderId);

  if (updateError) {
    console.error("Failed to update order status", updateError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update order");
  }

  if (body.status === "cancelled") {
    await releaseOrderStock(adminDb, orderId);
  }
  if (body.status === "refunded") {
    await applyRefund(adminDb, orderId, c.env);
  }
  if (body.status === "in_production") {
    await ensurePrintJob(adminDb, orderId);
  }

  await adminDb.from("order_status_history").insert({
    order_id: orderId,
    from_status: current.status,
    to_status: body.status,
    changed_by: actor.id,
    note: body.note
  });

  if (body.status === "delivered") {
    const { data: delivered } = await adminDb
      .from("orders")
      .select("order_number,user_id")
      .eq("id", orderId)
      .maybeSingle();
    const order = delivered as unknown as { order_number: string; user_id: string } | null;
    if (order) {
      await adminDb.from("notifications").insert({
        user_id: order.user_id,
        type: "order_status",
        title: "Замовлення доставлено",
        body: `Замовлення ${order.order_number} доставлено`,
        data: { orderId }
      });
      await sendUserEmail(adminDb, c.env, order.user_id, "order_delivered", {
        orderNumber: order.order_number
      });
    }
  }

  return c.json(await loadAdminOrder(adminDb, orderId));
});

// FR-44: a waybill is created for a ready_to_ship order; the order moves to
// shipped and the buyer gets an in-app notification.
admin.post("/admin/orders/:orderId/shipment", async (c) => {
  const body = await parseJson(c, shipmentSchema);
  const actor = c.get("user");
  const adminDb = adminClient(c.env);
  const orderId = c.req.param("orderId");

  return runIdempotent(c, "POST /admin/orders/{id}/shipment", body, async () => {
    const { data, error } = await adminDb
      .from("orders")
      .select("id,order_number,user_id,customer_email,status")
      .eq("id", orderId)
      .maybeSingle();

    if (error) {
      console.error("Failed to load order for shipment", error);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create shipment");
    }
    if (!data) {
      throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
    }
    const order = data as unknown as {
      id: string;
      order_number: string;
      user_id: string;
      customer_email: string;
      status: string;
    };

    if (order.status !== "ready_to_ship") {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "ЕН створюється лише для замовлення, готового до відправлення"
      );
    }

    const created = createDemoShipment(order.order_number, body);
    if (!created) {
      throw new AppError(422, "VALIDATION_ERROR", "Місто або пункт доставки не знайдено", [
        { field: "warehouseId", message: "unknown warehouse for this city" }
      ]);
    }

    const now = new Date().toISOString();
    const { data: shipmentData, error: shipmentError } = await adminDb
      .from("shipments")
      .insert({
        order_id: order.id,
        provider: "nova_poshta",
        tracking_number: created.trackingNumber,
        status: "created",
        shipped_at: now,
        raw: created.raw
      })
      .select("*")
      .single();

    if (shipmentError?.code === "23505") {
      throw new AppError(409, "CONFLICT", "Для замовлення вже створено ЕН");
    }
    if (shipmentError || !shipmentData) {
      console.error("Failed to create shipment", shipmentError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create shipment");
    }
    const shipment = shipmentData as unknown as ShipmentRow;

    const { data: moved, error: moveError } = await adminDb
      .from("orders")
      .update({ status: "shipped" })
      .eq("id", order.id)
      .eq("status", "ready_to_ship")
      .select("id")
      .maybeSingle();

    if (moveError || !moved) {
      // Another admin changed the order meanwhile; drop the waybill we made.
      console.error("Failed to mark order shipped", moveError);
      await adminDb.from("shipments").delete().eq("id", shipment.id);
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Статус замовлення змінився, спробуйте ще раз"
      );
    }

    await adminDb.from("order_status_history").insert({
      order_id: order.id,
      from_status: "ready_to_ship",
      to_status: "shipped",
      changed_by: actor.id,
      note: `ЕН ${shipment.tracking_number}`
    });

    await adminDb.from("notifications").insert({
      user_id: order.user_id,
      type: "order_status",
      title: "Замовлення відправлено",
      body: `Замовлення ${order.order_number} відправлено, ЕН ${shipment.tracking_number}`,
      data: { orderId: order.id, trackingNumber: shipment.tracking_number }
    });
    await sendUserEmail(adminDb, c.env, order.user_id, "order_shipped", {
      orderNumber: order.order_number,
      trackingNumber: shipment.tracking_number
    });

    return { status: 201 as const, body: mapShipment(shipment) };
  });
});

admin.post("/admin/orders/:orderId/refund", async (c) => {
  const body = await parseJson(c, refundSchema);
  const actor = c.get("user");
  const adminDb = adminClient(c.env);
  const orderId = c.req.param("orderId");

  return runIdempotent(c, "POST /admin/orders/{id}/refund", body, async () => {
    const { data, error } = await adminDb
      .from("orders")
      .select("id,order_number,user_id,status,total_minor")
      .eq("id", orderId)
      .maybeSingle();

    if (error) {
      console.error("Failed to load order for refund", error);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to refund order");
    }
    if (!data) {
      throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
    }
    const order = data as unknown as {
      id: string;
      order_number: string;
      user_id: string;
      status: string;
      total_minor: number;
    };

    if (!canTransition(order.status, "refunded")) {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Повернення недоступне для статусу ${order.status}`
      );
    }
    if (body.amountMinor != null && body.amountMinor !== order.total_minor) {
      throw new AppError(422, "VALIDATION_ERROR", "Часткове повернення поки не підтримується", [
        { field: "amountMinor", message: "must equal the order total" }
      ]);
    }

    const { data: moved, error: moveError } = await adminDb
      .from("orders")
      .update({
        status: "refunded",
        payment_status: "refunded",
        refunded_at: new Date().toISOString()
      })
      .eq("id", order.id)
      .eq("status", order.status)
      .select("id")
      .maybeSingle();

    if (moveError) {
      console.error("Failed to refund order", moveError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to refund order");
    }
    if (!moved) {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Статус замовлення змінився, спробуйте ще раз"
      );
    }

    await applyRefund(adminDb, order.id, c.env);

    await adminDb.from("order_status_history").insert({
      order_id: order.id,
      from_status: order.status,
      to_status: "refunded",
      changed_by: actor.id,
      note: body.reason
    });

    await adminDb.from("notifications").insert({
      user_id: order.user_id,
      type: "payment",
      title: "Кошти повернено",
      body: `За замовленням ${order.order_number} оформлено повернення коштів`,
      data: { orderId: order.id }
    });

    return { status: 200 as const, body: await loadAdminOrder(adminDb, order.id) };
  });
});
