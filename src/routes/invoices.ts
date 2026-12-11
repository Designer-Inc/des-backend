import { Hono } from "hono";
import type { Context } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { sendEmail } from "../lib/email";
import { fileUrl } from "../lib/file-url";
import { AppError } from "../lib/errors";
import { runIdempotent } from "../lib/idempotency";
import {
  DEFAULT_DUE_IN_DAYS,
  INVOICE_COLUMNS,
  MAX_DUE_IN_DAYS,
  mapInvoice,
  type InvoiceRow
} from "../lib/invoice";
import {
  INVOICE_ORDER_COLUMNS,
  ensureInvoicePdf,
  insertInvoice,
  loadCompanyProfile,
  requireCompanyProfile,
  type InvoiceOrder
} from "../lib/invoice-service";
import { adminClient } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";

const createSchema = z.object({
  dueInDays: z.number().int().min(1).max(MAX_DUE_IN_DAYS).default(DEFAULT_DUE_IN_DAYS)
});

const idSchema = z.guid();

export const invoices = new Hono<AppEnv>();

function isStaff(role: string): boolean {
  return ["moderator", "admin", "super_admin"].includes(role);
}

function uuidOr404(raw: string, message: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", message);
  return parsed.data;
}

/** Тіло необов'язкове: порожнє означає `{}`, зіпсований JSON це 400. */
async function readOptionalBody(c: Context<AppEnv>): Promise<z.infer<typeof createSchema>> {
  const raw = await c.req.text();
  let json: unknown = {};
  if (raw.trim() !== "") {
    try {
      json = JSON.parse(raw);
    } catch {
      throw new AppError(400, "VALIDATION_ERROR", "Request body must be valid JSON");
    }
  }
  const result = createSchema.safeParse(json ?? {});
  if (!result.success) {
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Request validation failed",
      result.error.issues.map((issue) => ({
        field: issue.path.map(String).join(".") || undefined,
        message: issue.message
      }))
    );
  }
  return result.data;
}

async function loadOrder(admin: SupabaseClient, orderId: string): Promise<InvoiceOrder | null> {
  const { data, error } = await admin
    .from("orders")
    .select(INVOICE_ORDER_COLUMNS)
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load order for invoice", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load order");
  }
  return (data as unknown as InvoiceOrder | null) ?? null;
}

/** Власник або співробітник бачить замовлення; чужим воно виглядає як неіснуюче. */
function visibleOrder(order: InvoiceOrder | null, user: { id: string; role: string }): InvoiceOrder {
  if (!order || (order.user_id !== user.id && !isStaff(user.role))) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }
  return order;
}

async function loadInvoiceByOrder(admin: SupabaseClient, orderId: string): Promise<InvoiceRow | null> {
  const { data, error } = await admin
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .eq("order_id", orderId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load invoice", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load invoice");
  }
  return (data as unknown as InvoiceRow | null) ?? null;
}

invoices.post("/orders/:orderId/invoice", requireAuth, async (c) => {
  const orderId = uuidOr404(c.req.param("orderId"), "Замовлення не знайдено");
  const body = await readOptionalBody(c);
  const user = c.get("user");

  return runIdempotent(c, `POST /orders/${orderId}/invoice`, body, async () => {
    const admin = adminClient(c.env);
    const order = await loadOrder(admin, orderId);
    // Виставити рахунок може лише покупець; персонал його лише читає.
    if (!order || order.user_id !== user.id) {
      throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
    }
    if (order.payment_method !== "bank_transfer") {
      throw new AppError(
        422,
        "VALIDATION_ERROR",
        "Рахунок виставляється лише для оплати банківським переказом"
      );
    }
    if (order.status !== "pending_payment") {
      throw new AppError(409, "CONFLICT", "Замовлення вже не очікує оплати");
    }
    if (await loadInvoiceByOrder(admin, order.id)) {
      throw new AppError(409, "CONFLICT", "Рахунок для цього замовлення вже виставлено");
    }

    const profile = requireCompanyProfile(await loadCompanyProfile(admin, user.id));
    const invoice = await insertInvoice(admin, order, profile, body.dueInDays);
    invoice.pdf_file_id = await ensureInvoicePdf(admin, c.env, invoice, order);

    const { error: notifyError } = await admin.from("notifications").insert({
      user_id: user.id,
      type: "invoice",
      title: "Рахунок виставлено",
      body: `Рахунок ${invoice.number} до замовлення ${order.order_number}`,
      data: { orderId: order.id, invoiceId: invoice.id }
    });
    if (notifyError) console.error("Failed to notify about invoice", notifyError);
    await sendEmail(c.env, {
      to: user.email,
      template: "invoice_issued",
      data: { orderNumber: order.order_number, invoiceNumber: invoice.number }
    }).catch((error) => console.error("Failed to send invoice email", error));

    return { status: 201 as const, body: mapInvoice(invoice) };
  });
});

invoices.get("/orders/:orderId/invoice", requireAuth, async (c) => {
  const orderId = uuidOr404(c.req.param("orderId"), "Замовлення не знайдено");
  const admin = adminClient(c.env);
  const order = visibleOrder(await loadOrder(admin, orderId), c.get("user"));
  const invoice = await loadInvoiceByOrder(admin, order.id);
  if (!invoice) throw new AppError(404, "NOT_FOUND", "Рахунок не знайдено");
  return c.json(mapInvoice(invoice));
});

invoices.get("/invoices/:invoiceId/pdf", requireAuth, async (c) => {
  const invoiceId = uuidOr404(c.req.param("invoiceId"), "Рахунок не знайдено");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .eq("id", invoiceId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load invoice", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load invoice");
  }
  const invoice = data as unknown as InvoiceRow | null;
  if (!invoice) throw new AppError(404, "NOT_FOUND", "Рахунок не знайдено");

  const order = await loadOrder(admin, invoice.order_id);
  const visible = (() => {
    try {
      return visibleOrder(order, c.get("user"));
    } catch {
      throw new AppError(404, "NOT_FOUND", "Рахунок не знайдено");
    }
  })();

  // PDF міг не зібратися під час виставлення (недоступні шрифти): добудовуємо зараз.
  const fileId = await ensureInvoicePdf(admin, c.env, invoice, visible);
  if (!fileId) {
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося сформувати PDF рахунку, спробуйте пізніше");
  }
  return c.redirect(fileUrl(fileId), 302);
});
