import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { DEFAULT_DUE_IN_DAYS, INVOICE_COLUMNS, mapInvoice, type InvoiceRow } from "../lib/invoice";
import {
  ensureInvoicePdf,
  insertInvoice,
  loadCompanyProfile,
  requireCompanyProfile,
  type InvoiceOrder
} from "../lib/invoice-service";
import { bonusForLine, rootAuthorId } from "../lib/author-bonus";
import { quoteCart, type CartItemInput, type QuotedLine } from "../lib/cart";
import { sendUserEmail } from "../lib/email";
import { AppError } from "../lib/errors";
import { lockCanvasFiles } from "../lib/file-locks";
import { runIdempotent } from "../lib/idempotency";
import { mapShipment, type ShipmentRow } from "../lib/shipment";
import { adminClient } from "../lib/supabase";
import type { PublicUser } from "../lib/types";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const cartItemSchema = z.object({
  productId: z.guid(),
  variantId: z.guid(),
  designId: z.guid().nullish(),
  quantity: z.number().int().min(1).max(500),
  isSample: z.boolean().optional(),
  personalizationListId: z.guid().nullish(),
  personalizationTextElementId: z.string().max(100).nullish()
});

const deliverySchema = z.object({
  cityId: z.string().min(1).max(100),
  cityName: z.string().min(1).max(200),
  warehouseId: z.string().min(1).max(100),
  warehouseName: z.string().min(1).max(200),
  recipientName: z.string().min(1).max(200),
  recipientPhone: z.string().min(3).max(30)
});

const createOrderSchema = z.object({
  items: z.array(cartItemSchema).min(1).max(100),
  customer: z.object({
    name: z.string().min(1).max(200),
    email: z.email(),
    phone: z.string().min(3).max(30)
  }),
  delivery: deliverySchema,
  paymentMethod: z.enum(["card", "bank_transfer"]),
  customerNote: z.string().max(500).nullish(),
  disclaimerAccepted: z.literal(true),
  disclaimerVersion: z.string().min(1).max(50)
});

const cancelSchema = z.object({
  reason: z.string().min(3).max(300)
});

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
    .optional()
});

interface OrderRow {
  id: string;
  order_number: string;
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

export interface PaymentRow {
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

interface HistoryRow {
  from_status: string | null;
  to_status: string;
  note: string | null;
  created_at: string;
}

function mapSummary(row: OrderRow, itemCount: number) {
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

export function mapPayment(row: PaymentRow) {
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

function mapOrder(
  row: OrderRow,
  items: OrderItemRow[],
  payment: PaymentRow | null,
  invoice: InvoiceRow | null,
  shipment: ShipmentRow | null,
  history: HistoryRow[]
) {
  const timeline =
    history.length > 0
      ? history.map((event) => ({
          fromStatus: event.from_status ?? undefined,
          toStatus: event.to_status,
          at: event.created_at,
          note: event.note ?? undefined
        }))
      : [{ toStatus: row.status, at: row.created_at }];

  return {
    ...mapSummary(row, items.length),
    items: items.map(mapItem),
    customer: {
      name: row.customer_name,
      email: row.customer_email,
      phone: row.customer_phone
    },
    delivery: {
      cityId: row.delivery_city_id,
      cityName: row.delivery_city_name,
      warehouseId: row.delivery_warehouse_id,
      warehouseName: row.delivery_warehouse_name,
      recipientName: row.delivery_recipient_name,
      recipientPhone: row.delivery_recipient_phone
    },
    customerNote: row.customer_note,
    cancellationReason: row.cancellation_reason,
    payment: payment ? mapPayment(payment) : null,
    invoice: invoice ? mapInvoice(invoice) : null,
    shipment: shipment ? mapShipment(shipment) : null,
    timeline
  };
}

function orderNumber(): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  return `DZ-${date}-${suffix}`;
}

async function releaseLines(
  admin: ReturnType<typeof adminClient>,
  lines: Array<{ variantId: string; quantity: number }>
): Promise<void> {
  for (const line of lines) {
    const { error } = await admin.rpc("release_variant_stock", {
      p_variant_id: line.variantId,
      p_quantity: line.quantity
    });
    if (error) {
      console.error("Failed to release stock", { variantId: line.variantId, error });
    }
  }
}

async function reserveLines(
  admin: ReturnType<typeof adminClient>,
  lines: QuotedLine[],
  reserved: QuotedLine[]
): Promise<void> {
  for (const line of lines) {
    const { data, error } = await admin.rpc("reserve_variant_stock", {
      p_variant_id: line.variantId,
      p_quantity: line.quantity
    });
    if (error) {
      console.error("Failed to reserve stock", { variantId: line.variantId, error });
      throw new AppError(500, "INTERNAL_ERROR", "Failed to reserve stock");
    }
    if (data !== true) {
      throw new AppError(409, "OUT_OF_STOCK", "Недостатньо залишку для замовлення");
    }
    reserved.push(line);
  }
}

async function createSnapshot(
  admin: ReturnType<typeof adminClient>,
  line: QuotedLine,
  user: PublicUser
): Promise<string> {
  const source = line.snapshotSource;
  if (!source || !line.designId) {
    throw new AppError(422, "VALIDATION_ERROR", "Немає макета для знімка замовлення");
  }

  const objects = (source.canvas as { objects?: unknown[] } | null)?.objects;
  if (!Array.isArray(objects) || objects.length === 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Порожній макет не можна замовити");
  }

  const { data: latest, error: latestError } = await admin
    .from("design_versions")
    .select("version_number")
    .eq("design_id", line.designId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestError) {
    console.error("Failed to read design version number", latestError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to snapshot design");
  }

  const versionNumber =
    ((latest as unknown as { version_number: number } | null)?.version_number ?? 0) + 1;

  const { data, error } = await admin
    .from("design_versions")
    .insert({
      design_id: line.designId,
      version_number: versionNumber,
      source: "order_snapshot",
      status: "pending_moderation",
      canvas: source.canvas,
      base_product_id: line.productId,
      print_area_id: source.printAreaId,
      rights_confirmed_at: source.rightsConfirmedAt,
      rights_document_version: source.rightsDocumentVersion,
      author_bonus_percent: line.authorBonusPercent,
      created_by: user.id
    })
    .select("id")
    .single();

  if (error || !data) {
    console.error("Failed to create order snapshot", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to snapshot design");
  }

  await lockCanvasFiles(admin, source.canvas as { objects?: Array<{ fileId?: string }> });
  return (data as unknown as { id: string }).id;
}

async function loadOrder(
  admin: ReturnType<typeof adminClient>,
  orderId: string,
  userId: string
) {
  const { data, error } = await admin
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load order", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load order");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }

  const order = data as unknown as OrderRow;
  const [items, payment, invoice, shipment, history] = await Promise.all([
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
    admin.from("invoices").select(INVOICE_COLUMNS).eq("order_id", order.id).maybeSingle(),
    admin.from("shipments").select("*").eq("order_id", order.id).maybeSingle(),
    admin
      .from("order_status_history")
      .select("from_status,to_status,note,created_at")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true })
  ]);

  if (items.error) {
    console.error("Failed to load order items", items.error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load order");
  }

  return mapOrder(
    order,
    (items.data ?? []) as unknown as OrderItemRow[],
    (payment.data as unknown as PaymentRow | null) ?? null,
    (invoice.data as unknown as InvoiceRow | null) ?? null,
    (shipment.data as unknown as ShipmentRow | null) ?? null,
    (history.data ?? []) as unknown as HistoryRow[]
  );
}

export const orders = new Hono<AppEnv>();

orders.use("/orders", requireAuth);
orders.use("/orders/*", requireAuth);

orders.post("/orders", async (c) => {
  const body = await parseJson(c, createOrderSchema);
  const user = c.get("user");

  return runIdempotent(c, "POST /orders", body, async () => {
    const admin = adminClient(c.env);
    // FR-23: для банківського переказу потрібні реквізити, і перевіряємо їх до резервування залишків.
    const companyProfile =
      body.paymentMethod === "bank_transfer"
        ? requireCompanyProfile(await loadCompanyProfile(admin, user.id))
        : null;
    const { quote, lines } = await quoteCart(admin, body.items as CartItemInput[], {
      userId: user.id,
      delivery: {
        cityId: body.delivery.cityId,
        warehouseId: body.delivery.warehouseId
      }
    });

    const codes = new Set(quote.warnings.map((warning) => warning.code));
    if (codes.has("DESIGN_NOT_ORDERABLE") || codes.has("DESIGN_UNAVAILABLE")) {
      throw new AppError(409, "DESIGN_NOT_ORDERABLE", "Дизайн не можна замовити");
    }
    if (codes.has("PERSONALIZATION_MISMATCH")) {
      const mismatch = quote.warnings.find((warning) => warning.code === "PERSONALIZATION_MISMATCH");
      throw new AppError(
        422,
        "PERSONALIZATION_MISMATCH",
        mismatch?.message ?? "Список імен не відповідає замовленню"
      );
    }
    if (codes.has("DPI_TOO_LOW")) {
      throw new AppError(422, "DPI_TOO_LOW", "Роздільна здатність зображення менша за 72 DPI");
    }
    if (!lines.every((line) => line.stockAvailable)) {
      throw new AppError(409, "OUT_OF_STOCK", "Недостатньо залишку для замовлення");
    }

    const reserved: QuotedLine[] = [];
    const snapshotIds: string[] = [];
    let orderId: string | null = null;

    try {
      await reserveLines(admin, lines, reserved);

      const versionIds = new Map<number, string>();
      for (const line of lines) {
        if (line.needsSnapshot) {
          versionIds.set(line.position, await createSnapshot(admin, line, user));
          snapshotIds.push(versionIds.get(line.position) as string);
        } else if (line.designVersionId) {
          versionIds.set(line.position, line.designVersionId);
        }
      }

      const { data: orderData, error: orderError } = await admin
        .from("orders")
        .insert({
          order_number: orderNumber(),
          user_id: user.id,
          status: "pending_payment",
          payment_status: "pending",
          payment_method: body.paymentMethod,
          customer_name: body.customer.name,
          customer_email: body.customer.email,
          customer_phone: body.customer.phone,
          customer_note: body.customerNote ?? null,
          delivery_city_id: body.delivery.cityId,
          delivery_city_name: body.delivery.cityName,
          delivery_warehouse_id: body.delivery.warehouseId,
          delivery_warehouse_name: body.delivery.warehouseName,
          delivery_recipient_name: body.delivery.recipientName,
          delivery_recipient_phone: body.delivery.recipientPhone,
          delivery_cost_minor: quote.deliveryMinor,
          subtotal_minor: quote.subtotalMinor,
          discount_minor: quote.discountMinor,
          currency: quote.currency
        })
        .select("*")
        .single();

      if (orderError || !orderData) {
        console.error("Failed to create order", orderError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to create order");
      }

      const order = orderData as unknown as OrderRow;
      orderId = order.id;

      const rootAuthors = new Map<string, string | null>();
      for (const line of lines) {
        if (!line.designId || rootAuthors.has(line.designId)) continue;
        rootAuthors.set(line.designId, await rootAuthorId(admin, line.designId));
      }

      const itemRows = lines.map((line) => ({
        order_id: order.id,
        position: line.position,
        product_id: line.productId,
        variant_id: line.variantId,
        design_id: line.designId,
        design_version_id: versionIds.get(line.position) ?? null,
        product_name: line.productName,
        variant_name: line.variantName,
        unit_price_minor: line.unitPriceMinor,
        quantity: line.quantity,
        discount_percent: line.discountPercent,
        is_sample: line.isSample,
        personalization_list_id: line.personalizationListId ?? null,
        personalization_text_element_id: line.personalizationTextElementId ?? null,
        author_bonus_minor: line.designId
          ? bonusForLine(
              rootAuthors.get(line.designId) ?? null,
              user.id,
              line.lineTotalMinor,
              line.authorBonusPercent
            )
          : 0
      }));

      const { error: itemError } = await admin.from("order_items").insert(itemRows);
      if (itemError) {
        console.error("Failed to create order items", itemError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to create order");
      }

      const { error: consentError } = await admin.from("legal_acceptances").insert({
        user_id: user.id,
        consent_type: "order_disclaimer",
        document_version: body.disclaimerVersion,
        context_type: "checkout",
        context_id: order.id
      });
      if (consentError) {
        console.error("Failed to store order disclaimer", consentError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to store disclaimer acceptance");
      }

      const { error: historyError } = await admin
        .from("order_status_history")
        .insert({
          order_id: order.id,
          from_status: null,
          to_status: "pending_payment",
          changed_by: user.id,
          note: "Замовлення створено"
        });
      if (historyError) {
        console.error("Failed to write order history", historyError);
      }

      // FR-23: банківський переказ одразу отримує рахунок із терміном 3 дні.
      let invoice: InvoiceRow | null = null;
      if (companyProfile) {
        invoice = await insertInvoice(
          admin,
          order as unknown as InvoiceOrder,
          companyProfile,
          DEFAULT_DUE_IN_DAYS
        );
        invoice.pdf_file_id = await ensureInvoicePdf(
          admin,
          c.env,
          invoice,
          order as unknown as InvoiceOrder
        );
      }

      await sendUserEmail(admin, c.env, user.id, "order_created", {
        orderNumber: order.order_number
      });

      return {
        status: 201 as const,
        body: {
          order: await loadOrder(admin, order.id, user.id),
          payment: null,
          invoice: invoice ? mapInvoice(invoice) : null
        }
      };
    } catch (error) {
      if (orderId) {
        await admin.from("orders").delete().eq("id", orderId);
      }
      if (snapshotIds.length > 0) {
        await admin.from("design_versions").delete().in("id", snapshotIds);
      }
      await releaseLines(admin, reserved);
      throw error;
    }
  });
});

orders.get("/orders", async (c) => {
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid order query");
  }
  const { page, limit, status } = parsed.data;
  const user = c.get("user");
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin
    .from("orders")
    .select("*", { count: "exact" })
    .eq("user_id", user.id);

  if (status) query = query.eq("status", status);

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list orders", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list orders");
  }

  const rows = (data ?? []) as unknown as OrderRow[];
  const counts = new Map<string, number>();
  if (rows.length > 0) {
    const { data: items, error: itemsError } = await admin
      .from("order_items")
      .select("order_id")
      .in("order_id", rows.map((row) => row.id));
    if (itemsError) {
      console.error("Failed to count order items", itemsError);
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

orders.get("/orders/:orderId", async (c) => {
  const user = c.get("user");
  const order = await loadOrder(adminClient(c.env), c.req.param("orderId"), user.id);
  return c.json(order);
});

orders.get("/orders/:orderId/shipment", async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const orderId = c.req.param("orderId");

  const { data: owned, error: ownerError } = await admin
    .from("orders")
    .select("id")
    .eq("id", orderId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (ownerError) {
    console.error("Failed to load order for shipment", ownerError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load shipment");
  }
  if (!owned) {
    throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");
  }

  const { data, error } = await admin
    .from("shipments")
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load shipment", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load shipment");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Відправлення ще не створено");
  }

  return c.json(mapShipment(data as unknown as ShipmentRow));
});

orders.post("/orders/:orderId/cancel", async (c) => {
  const body = await parseJson(c, cancelSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);
  const orderId = c.req.param("orderId");

  const { data, error } = await admin
    .from("orders")
    .update({
      status: "cancelled",
      cancellation_reason: body.reason,
      cancelled_at: new Date().toISOString()
    })
    .eq("id", orderId)
    .eq("user_id", user.id)
    .eq("status", "pending_payment")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Failed to cancel order", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to cancel order");
  }
  if (!data) {
    throw new AppError(409, "INVALID_STATUS_TRANSITION", "Замовлення не можна скасувати");
  }

  const { data: released, error: releaseError } = await admin
    .from("orders")
    .update({ stock_released_at: new Date().toISOString() })
    .eq("id", orderId)
    .is("stock_released_at", null)
    .select("id")
    .maybeSingle();

  if (releaseError) {
    console.error("Failed to mark stock released", releaseError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to cancel order");
  }

  if (released) {
    const { data: items } = await admin
      .from("order_items")
      .select("variant_id,quantity")
      .eq("order_id", orderId);
    await releaseLines(
      admin,
      ((items ?? []) as Array<{ variant_id: string; quantity: number }>).map((item) => ({
        variantId: item.variant_id,
        quantity: item.quantity
      }))
    );
  }

  await admin.from("order_status_history").insert({
    order_id: orderId,
    from_status: "pending_payment",
    to_status: "cancelled",
    changed_by: user.id,
    note: body.reason
  });

  return c.json(await loadOrder(admin, orderId, user.id));
});
