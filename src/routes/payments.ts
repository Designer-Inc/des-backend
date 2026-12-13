import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { rootAuthorId } from "../lib/author-bonus";
import { sendUserEmail } from "../lib/email";
import { AppError } from "../lib/errors";
import { runIdempotent } from "../lib/idempotency";
import { ensurePrintJob } from "../lib/print-jobs";
import { decodeLiqPayData, liqpaySignature } from "../lib/liqpay";
import { createPayment } from "../lib/payment";
import { permissionsForRole } from "../lib/permissions";
import { adminClient } from "../lib/supabase";
import { timingSafeEqual } from "../lib/timing-safe";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const paymentSchema = z
  .object({ returnUrl: z.url().nullish() })
  .default({});

const devCompleteSchema = z.object({
  status: z.enum(["success", "failed"])
});

const webhookSchema = z.object({
  eventId: z.string().min(1).max(200),
  paymentId: z.guid(),
  status: z.enum(["success", "failed"]),
  amountMinor: z.number().int().positive().optional()
});

interface PaymentRow {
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
}

interface OrderRow {
  id: string;
  order_number: string;
  user_id: string;
  customer_email: string;
  status: string;
  payment_method: string;
  total_minor: number;
  currency: string;
}

interface OrderItemRow {
  id: string;
  design_id: string | null;
  design_version_id: string | null;
  line_total_minor: number;
  author_bonus_minor: number;
}

function mapPayment(row: PaymentRow) {
  return {
    id: row.id,
    orderId: row.order_id,
    provider: row.provider,
    method: row.method,
    status: row.status,
    amountMinor: row.amount_minor,
    currency: row.currency,
    paymentUrl: row.provider_payment_url,
    failureReason: row.failure_reason,
    paidAt: row.paid_at,
    createdAt: row.created_at
  };
}

async function loadPayment(
  admin: SupabaseClient,
  paymentId: string
): Promise<PaymentRow> {
  const { data, error } = await admin
    .from("payments")
    .select("*")
    .eq("id", paymentId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load payment", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load payment");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Платіж не знайдено");
  }
  return data as unknown as PaymentRow;
}

export interface PaidOrder {
  id: string;
  user_id: string;
  order_number: string;
  customer_email?: string;
}

export async function applyPaidOrder(
  admin: SupabaseClient,
  order: PaidOrder,
  payment: { id: string } | null,
  env?: AppEnv["Bindings"]
): Promise<void> {
  const { data: itemData, error: itemError } = await admin
    .from("order_items")
    .select("id,design_id,design_version_id,line_total_minor,author_bonus_minor")
    .eq("order_id", order.id);

  if (itemError) {
    console.error("Failed to load paid order items", itemError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
  }
  const items = (itemData ?? []) as unknown as OrderItemRow[];

  const versionIds = items
    .map((item) => item.design_version_id)
    .filter((id): id is string => Boolean(id));

  let allPublished = true;
  if (versionIds.length > 0) {
    const { data: versions, error: versionError } = await admin
      .from("design_versions")
      .select("id,status")
      .in("id", versionIds);
    if (versionError) {
      console.error("Failed to load design versions", versionError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
    }
    allPublished = ((versions ?? []) as Array<{ status: string }>).every(
      (version) => version.status === "published"
    );
  }

  const nextStatus = allPublished ? "in_production" : "on_moderation";
  const { data: updated, error: orderError } = await admin
    .from("orders")
    .update({ status: nextStatus })
    .eq("id", order.id)
    .eq("status", "paid")
    .select("id")
    .maybeSingle();

  if (orderError) {
    console.error("Failed to move paid order", orderError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
  }

  if (updated) {
    await admin.from("order_status_history").insert({
      order_id: order.id,
      from_status: "paid",
      to_status: nextStatus,
      note: "Оплату підтверджено"
    });
  }

  for (const item of items) {
    if (!item.design_id || item.author_bonus_minor <= 0) continue;
    const authorId = await rootAuthorId(admin, item.design_id);
    if (!authorId || authorId === order.user_id) continue;

    const percent =
      item.line_total_minor > 0
        ? Math.round((item.author_bonus_minor * 10000) / item.line_total_minor) / 100
        : 0;
    const { error: bonusError } = await admin.from("author_bonuses").insert({
      order_item_id: item.id,
      author_id: authorId,
      design_id: item.design_id,
      amount_minor: item.author_bonus_minor,
      percent,
      status: "accrued"
    });
    if (bonusError && bonusError.code !== "23505") {
      console.error("Failed to accrue author bonus", bonusError);
    }
  }

  const designIds = [
    ...new Set(items.map((item) => item.design_id).filter(Boolean))
  ] as string[];
  for (const designId of designIds) {
    const { error } = await admin.rpc("increment_design_order_count", {
      p_design_id: designId
    });
    if (error) console.error("Failed to increment design order count", error);
  }

  if (nextStatus === "in_production") {
    await ensurePrintJob(admin, order.id);
  }

  await admin.from("notifications").insert({
    user_id: order.user_id,
    type: "payment",
    title: "Оплату отримано",
    body: `Замовлення ${order.order_number} оплачено`,
    data: { orderId: order.id, paymentId: payment?.id ?? null }
  });
  if (env && order.customer_email) {
    await sendUserEmail(admin, env, order.user_id, "order_paid", {
      orderNumber: order.order_number
    });
  }
}

async function settlePayment(
  admin: SupabaseClient,
  paymentId: string,
  status: "success" | "failed",
  amountMinor?: number,
  env?: AppEnv["Bindings"]
): Promise<void> {
  const payment = await loadPayment(admin, paymentId);

  if (status === "success" && amountMinor !== undefined) {
    if (amountMinor !== payment.amount_minor) {
      throw new AppError(
        422,
        "PAYMENT_FAILED",
        "Сума платежу не збігається з сумою замовлення"
      );
    }
  }

  if (status === "failed" && payment.status === "failed") return;
  if (status === "failed" && payment.status === "success") {
    throw new AppError(409, "INVALID_STATUS_TRANSITION", "Платіж уже успішний");
  }

  const { data: orderData, error: orderError } = await admin
    .from("orders")
    .select("id,order_number,user_id,customer_email,status,payment_method,total_minor,currency")
    .eq("id", payment.order_id)
    .maybeSingle();

  if (orderError || !orderData) {
    console.error("Failed to load payment order", orderError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
  }
  const order = orderData as unknown as OrderRow;

  // The payment may have been marked successful before order settlement failed.
  if (status === "success" && payment.status === "success") {
    if (order.status !== "paid") return;
    await applyPaidOrder(admin, order, payment, env);
    return;
  }

  const now = new Date().toISOString();
  const { error: updateError } = await admin
    .from("payments")
    .update(
      status === "success"
        ? { status: "success", paid_at: now, failure_reason: null }
        : { status: "failed", failure_reason: "Відхилено на demo-сторінці" }
    )
    .eq("id", payment.id);

  if (updateError) {
    console.error("Failed to update payment", updateError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
  }

  if (status === "success" && order.status === "pending_payment") {
    // The DB trigger that used to log this is skipped for service-role writes.
    await admin.from("order_status_history").insert({
      order_id: order.id,
      from_status: "pending_payment",
      to_status: "paid",
      note: "Оплату підтверджено"
    });
  }

  if (status === "success") {
    await applyPaidOrder(admin, order, payment, env);
  } else if (env) {
    await sendUserEmail(admin, env, order.user_id, "payment_failed", {
      orderNumber: order.order_number
    });
  }
}

export const payments = new Hono<AppEnv>();

payments.use("/orders/*", requireAuth);

payments.post("/orders/:orderId/payment", async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const orderId = c.req.param("orderId");
  const body = await parseJson(c, paymentSchema, { optional: true });

  return runIdempotent(c, "POST /orders/{id}/payment", body, async () => {
    const { data: orderData, error: orderError } = await admin
      .from("orders")
      .select("id,order_number,status,payment_method,total_minor,currency")
      .eq("id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (orderError) {
      console.error("Failed to load order for payment", orderError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create payment");
    }
    if (!orderData) {
      throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
    }
    const order = orderData as unknown as {
      id: string;
      order_number: string;
      status: string;
      payment_method: string;
      total_minor: number;
      currency: string;
    };

    if (order.status !== "pending_payment") {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Оплатити можна лише замовлення без оплати"
      );
    }
    if (order.payment_method !== "card") {
      throw new AppError(
        422,
        "VALIDATION_ERROR",
        "Для банківського переказу використовуйте рахунок"
      );
    }

    const { data: existingData, error: existingError } = await admin
      .from("payments")
      .select("*")
      .eq("order_id", order.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingError) {
      console.error("Failed to load existing payment", existingError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create payment");
    }

    const existing = existingData as unknown as PaymentRow | null;
    if (existing?.status === "success") {
      throw new AppError(409, "INVALID_STATUS_TRANSITION", "Замовлення вже оплачене");
    }
    if (existing?.status === "pending" || existing?.status === "failed") {
      const { data, error } = await admin
        .from("payments")
        .update({ status: "pending", failure_reason: null, paid_at: null })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error || !data) {
        console.error("Failed to reset payment", error);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to create payment");
      }
      return { status: 201 as const, body: mapPayment(data as unknown as PaymentRow) };
    }

    const created = await createPayment(c.env, {
      orderId: order.id,
      orderNumber: order.order_number,
      amountMinor: order.total_minor,
      currency: order.currency,
      description: `Замовлення ${order.order_number}`
    });
    const { data, error } = await admin
      .from("payments")
      .insert({
        id: created.paymentId,
        order_id: order.id,
        provider: created.provider,
        method: "card",
        status: "pending",
        amount_minor: order.total_minor,
        currency: order.currency,
        provider_transaction_id: created.transactionId,
        provider_payment_url: created.paymentUrl
      })
      .select("*")
      .single();

    if (error || !data) {
      console.error("Failed to create payment", error);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create payment");
    }

    return { status: 201 as const, body: mapPayment(data as unknown as PaymentRow) };
  });
});

// Status for the return page after the hosted payment: the owner of the order
// or an admin may read it; anyone else gets 404 so ids do not leak.
payments.get("/payments/:paymentId", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const paymentId = c.req.param("paymentId");
  if (!z.guid().safeParse(paymentId).success) {
    throw new AppError(404, "NOT_FOUND", "Платіж не знайдено");
  }

  const payment = await loadPayment(admin, paymentId);
  if (user.role !== "admin" && user.role !== "super_admin") {
    const { data, error } = await admin
      .from("orders")
      .select("id")
      .eq("id", payment.order_id)
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) {
      console.error("Failed to check payment owner", error);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to load payment");
    }
    if (!data) {
      throw new AppError(404, "NOT_FOUND", "Платіж не знайдено");
    }
  }

  c.header("Cache-Control", "no-store");
  return c.json(mapPayment(payment));
});

// Demo payment page: exists only with DEMO_MODE=true (checked before auth so the
// route stays invisible otherwise). Only the order owner or a user with the
// admin:orders permission may settle it; anyone else gets 404 so ids do not leak.
payments.post(
  "/dev/payments/:paymentId/complete",
  async (c, next) => {
    if (c.env.DEMO_MODE !== "true") {
      throw new AppError(404, "NOT_FOUND", "Not found");
    }
    await next();
  },
  requireAuth,
  async (c) => {
    const user = c.get("user");
    const admin = adminClient(c.env);
    const paymentId = c.req.param("paymentId");
    if (!z.guid().safeParse(paymentId).success) {
      throw new AppError(404, "NOT_FOUND", "Платіж не знайдено");
    }
    const body = await parseJson(c, devCompleteSchema);

    const payment = await loadPayment(admin, paymentId);
    if (!permissionsForRole(user.role).includes("admin:orders")) {
      const { data, error } = await admin
        .from("orders")
        .select("id")
        .eq("id", payment.order_id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (error) {
        console.error("Failed to check payment owner", error);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to settle payment");
      }
      if (!data) {
        throw new AppError(404, "NOT_FOUND", "Платіж не знайдено");
      }
    }

    await settlePayment(admin, paymentId, body.status, undefined, c.env);
    return c.json({ ok: true });
  }
);

async function processWebhook(
  admin: SupabaseClient,
  provider: string,
  paymentId: string,
  eventId: string,
  payload: unknown,
  status: "success" | "failed",
  amountMinor?: number,
  env?: AppEnv["Bindings"]
): Promise<Response> {
  const { error: eventError } = await admin.from("payment_events").insert({
    payment_id: paymentId,
    provider,
    event_id: eventId,
    payload,
    status: "received"
  });

  if (eventError) {
    if (eventError.code === "23505") {
      const { data: existing, error: existingError } = await admin
        .from("payment_events")
        .select("status")
        .eq("provider", provider)
        .eq("event_id", eventId)
        .maybeSingle();
      if (existingError) {
        console.error("Failed to load payment event", existingError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to process webhook");
      }
      // Only a processed event is truly a duplicate; a failed one must be retried.
      if ((existing as { status: string } | null)?.status === "processed") {
        return Response.json({ ok: true });
      }
    } else {
      console.error("Failed to store payment event", eventError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to process webhook");
    }
  }

  try {
    await settlePayment(admin, paymentId, status, amountMinor, env);
    await admin
      .from("payment_events")
      .update({
        status: "processed",
        error: null,
        processed_at: new Date().toISOString()
      })
      .eq("provider", provider)
      .eq("event_id", eventId);
  } catch (error) {
    await admin
      .from("payment_events")
      .update({
        status: "failed",
        error: error instanceof Error ? error.message : "unknown",
        processed_at: new Date().toISOString()
      })
      .eq("provider", provider)
      .eq("event_id", eventId);
    throw error;
  }

  return Response.json({ ok: true });
}

payments.post("/webhooks/payments/:provider", async (c) => {
  const provider = c.req.param("provider");
  if (provider !== "liqpay" && provider !== "wayforpay") {
    throw new AppError(404, "NOT_FOUND", "Unknown payment provider");
  }

  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = await c.req.formData();
    const data = String(form.get("data") ?? "");
    const signature = String(form.get("signature") ?? "");
    const privateKey = c.env.LIQPAY_PRIVATE_KEY;

    if (!privateKey) {
      throw new AppError(401, "UNAUTHORIZED", "LiqPay private key is not configured");
    }
    if (!data || !signature || !timingSafeEqual(await liqpaySignature(data, privateKey), signature)) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid LiqPay signature");
    }

    let callback;
    try {
      callback = decodeLiqPayData(data);
    } catch (error) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        error instanceof Error ? error.message : "Invalid LiqPay payload"
      );
    }

    const admin = adminClient(c.env);
    const { data: orderData, error: orderError } = await admin
      .from("orders")
      .select("id")
      .eq("order_number", callback.orderId)
      .maybeSingle();

    if (orderError) {
      console.error("Failed to resolve LiqPay order", orderError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to process webhook");
    }
    if (!orderData) {
      throw new AppError(404, "NOT_FOUND", "Order not found");
    }

    const { data: paymentData, error: paymentError } = await admin
      .from("payments")
      .select("id")
      .eq("order_id", (orderData as unknown as { id: string }).id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (paymentError || !paymentData) {
      console.error("Failed to resolve LiqPay payment", paymentError);
      throw new AppError(404, "NOT_FOUND", "Payment not found");
    }

    return processWebhook(
      admin,
      provider,
      (paymentData as unknown as { id: string }).id,
      callback.eventId,
      callback,
      callback.status,
      callback.amountMinor,
      c.env
    );
  }

  if (c.env.DEMO_MODE !== "true") {
    throw new AppError(401, "UNAUTHORIZED", "Webhook signature verification is not configured");
  }

  const body = await parseJson(c, webhookSchema);
  const admin = adminClient(c.env);
  await loadPayment(admin, body.paymentId);

  return processWebhook(
    admin,
    provider,
    body.paymentId,
    body.eventId,
    body,
    body.status,
    body.amountMinor,
    c.env
  );
});
