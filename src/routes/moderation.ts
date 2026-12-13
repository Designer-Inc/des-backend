import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { canvasDpiInfo, type CanvasImageObject, type FileSize } from "../lib/dpi";
import { sendUserEmail } from "../lib/email";
import { AppError } from "../lib/errors";
import { runIdempotent } from "../lib/idempotency";
import { ensurePrintJob } from "../lib/print-jobs";
import {
  planDesignDecision,
  planOrderDecision,
  planReportResolution
} from "../lib/moderation";
import { mapReport, type ReportRow } from "../lib/report";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth, requireRole } from "../middleware/auth";
import { applyRefund, loadAdminOrder, mapSummary, type OrderRow } from "./admin";
import { mapDesigns, type DesignRow } from "./designs";
import { mapPayment, type PaymentRow } from "./orders";

const pageFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
};

const designListQuery = z.object({
  ...pageFields,
  status: z
    .enum(["pending_moderation", "published", "rejected", "hidden"])
    .default("pending_moderation"),
  q: z.string().trim().max(100).optional()
});

const orderListQuery = z.object({
  ...pageFields,
  status: z.enum(["on_moderation", "in_production"]).default("on_moderation")
});

const reportListQuery = z.object({
  ...pageFields,
  status: z.enum(["open", "reviewing", "resolved", "dismissed"]).optional()
});

const designDecisionSchema = z.object({
  action: z.enum(["approve", "reject", "hide", "restore"]),
  versionId: z.guid().nullish(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional()
});

const orderDecisionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(500).optional()
});

const resolveReportSchema = z.object({
  action: z.enum(["dismiss", "hide_design"]),
  note: z.string().trim().max(1000).optional()
});

interface VersionRow {
  id: string;
  design_id: string;
  version_number: number;
  source: string;
  status: string;
  canvas: { objects?: CanvasImageObject[] } | null;
  print_area_id: string;
}

const MODERATABLE_STATUSES = ["pending_moderation", "published", "rejected", "hidden"];

function fail(message: string, error: unknown): never {
  console.error(message, error);
  throw new AppError(500, "INTERNAL_ERROR", message);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Версія, яку бачить модератор: для дизайну в черзі це остання версія
 * `pending_moderation`, для решти - поточна, а за її відсутності найновіша.
 */
function chooseVersion(design: DesignRow, versions: VersionRow[]): VersionRow | null {
  const own = versions
    .filter((version) => version.design_id === design.id)
    .sort((a, b) => b.version_number - a.version_number);
  if (design.status === "pending_moderation") {
    return own.find((version) => version.status === "pending_moderation") ?? own[0] ?? null;
  }
  return own.find((version) => version.id === design.current_version_id) ?? own[0] ?? null;
}

async function loadModerationDesigns(
  admin: SupabaseClient,
  rows: DesignRow[],
  viewer: { id: string; role: string }
) {
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const { data: versionData, error: versionError } = await admin
    .from("design_versions")
    .select("id,design_id,version_number,source,status,canvas,print_area_id")
    .in("design_id", ids);
  if (versionError) fail("Failed to load design versions", versionError);
  const versions = (versionData ?? []) as unknown as VersionRow[];

  const chosen = new Map<string, VersionRow>();
  for (const row of rows) {
    const version = chooseVersion(row, versions);
    if (version) chosen.set(row.id, version);
  }

  const areaIds = [...new Set([...chosen.values()].map((version) => version.print_area_id))];
  const fileIds = [
    ...new Set(
      [...chosen.values()].flatMap((version) =>
        (version.canvas?.objects ?? []).map((object) => object.fileId).filter(Boolean)
      )
    )
  ] as string[];

  const [areas, files, reports] = await Promise.all([
    areaIds.length > 0
      ? admin.from("print_areas").select("id,mockup_px_per_mm").in("id", areaIds)
      : Promise.resolve({ data: [], error: null }),
    fileIds.length > 0
      ? admin.from("files").select("id,width_px,height_px").in("id", fileIds)
      : Promise.resolve({ data: [], error: null }),
    admin
      .from("design_reports")
      .select("design_id")
      .in("design_id", ids)
      .in("status", ["open", "reviewing"])
  ]);
  if (areas.error) fail("Failed to load print areas", areas.error);
  if (files.error) fail("Failed to load design files", files.error);
  if (reports.error) fail("Failed to load design reports", reports.error);

  const pxPerMm = new Map(
    ((areas.data ?? []) as unknown as Array<{ id: string; mockup_px_per_mm: number | string }>).map(
      (area) => [area.id, Number(area.mockup_px_per_mm)]
    )
  );
  const sizes = new Map<string, FileSize>();
  for (const file of (files.data ?? []) as unknown as Array<{
    id: string;
    width_px: number | null;
    height_px: number | null;
  }>) {
    if (file.width_px && file.height_px) {
      sizes.set(file.id, { widthPx: file.width_px, heightPx: file.height_px });
    }
  }
  const reportCounts = new Map<string, number>();
  for (const report of (reports.data ?? []) as unknown as Array<{ design_id: string }>) {
    reportCounts.set(report.design_id, (reportCounts.get(report.design_id) ?? 0) + 1);
  }

  const mapped = await mapDesigns(admin, rows, viewer);
  return mapped.flatMap((design) => {
    const version = chosen.get(design.id);
    // Дизайн поза чернеткою завжди має версію; без неї елемент черги не має сенсу.
    if (!version) {
      console.error("Moderation design without a version", design.id);
      return [];
    }
    return [
      {
        ...design,
        versionId: version.id,
        versionNumber: version.version_number,
        versionSource: version.source,
        dpiInfo: canvasDpiInfo(
          version.canvas?.objects ?? [],
          pxPerMm.get(version.print_area_id) ?? 0,
          sizes
        ),
        reportCount: reportCounts.get(design.id) ?? 0
      }
    ];
  });
}

async function loadDesignRow(admin: SupabaseClient, designId: string): Promise<DesignRow> {
  const { data, error } = await admin
    .from("designs")
    .select("*")
    .eq("id", designId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) fail("Failed to load design", error);
  const design = data as unknown as DesignRow | null;
  if (!design || !MODERATABLE_STATUSES.includes(design.status)) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  return design;
}

async function notify(
  admin: SupabaseClient,
  userId: string,
  type: "moderation" | "report" | "order_status" | "payment",
  title: string,
  body: string,
  data: Record<string, unknown>
) {
  // Помилка сповіщення не відкочує рішення модератора (FR-48), лише пишеться в лог.
  const { error } = await admin
    .from("notifications")
    .insert({ user_id: userId, type, title, body, data });
  if (error) console.error("Failed to store moderation notification", error);
}

export const moderation = new Hono<AppEnv>();

moderation.use("/moderation/*", requireAuth, requireRole("moderator", "admin", "super_admin"));

// ---------------------------------------------------------------------------
// Дизайни

moderation.get("/moderation/designs", async (c) => {
  const parsed = designListQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid moderation query");
  }
  const { page, limit, status, q } = parsed.data;
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin
    .from("designs")
    .select("*", { count: "exact" })
    .eq("status", status)
    .is("deleted_at", null);
  if (q) query = query.ilike("title", `%${escapeLike(q)}%`);

  // Черга йде від найстарішого подання, решта статусів - від найновіших змін.
  const { data, error, count } = await query
    .order("updated_at", { ascending: status === "pending_moderation" })
    .range(from, from + limit - 1);
  if (error) fail("Failed to list moderation designs", error);

  const rows = (data ?? []) as unknown as DesignRow[];
  const total = count ?? 0;
  return c.json({
    items: await loadModerationDesigns(admin, rows, c.get("user")),
    page,
    limit,
    total,
    hasMore: from + rows.length < total
  });
});

moderation.get("/moderation/designs/:designId", async (c) => {
  const admin = adminClient(c.env);
  const design = await loadDesignRow(admin, c.req.param("designId"));
  const [item] = await loadModerationDesigns(admin, [design], c.get("user"));
  if (!item) throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  return c.json(item);
});

/**
 * Застосовує рішення до дизайну. Supabase не дає транзакцій, тому кожен запис
 * умовний (`eq("status", ...)`), а при збої другого кроку перший відкочується.
 */
async function applyDesignDecision(
  admin: SupabaseClient,
  moderatorId: string,
  design: DesignRow,
  body: z.infer<typeof designDecisionSchema>,
  env: AppEnv["Bindings"]
) {
  const isReview = body.action === "approve" || body.action === "reject";

  let version: VersionRow | null = null;
  if (isReview) {
    const query = admin
      .from("design_versions")
      .select("id,design_id,version_number,source,status,canvas,print_area_id")
      .eq("design_id", design.id);
    const { data, error } = body.versionId
      ? await query.eq("id", body.versionId).maybeSingle()
      : await query
          .eq("status", "pending_moderation")
          .order("version_number", { ascending: false })
          .limit(1)
          .maybeSingle();
    if (error) fail("Failed to load design version", error);
    version = (data as unknown as VersionRow | null) ?? null;
    if (body.versionId && !version) {
      throw new AppError(404, "NOT_FOUND", "Версію дизайну не знайдено");
    }
  } else if (design.current_version_id) {
    const { data, error } = await admin
      .from("design_versions")
      .select("id,design_id,version_number,source,status,canvas,print_area_id")
      .eq("id", design.current_version_id)
      .maybeSingle();
    if (error) fail("Failed to load design version", error);
    version = (data as unknown as VersionRow | null) ?? null;
  }

  const plan = planDesignDecision({
    designStatus: design.status,
    versionStatus: version?.status ?? null,
    action: body.action,
    reason: body.reason,
    designTitle: design.title
  });
  if (!version) {
    throw new AppError(409, "INVALID_STATUS_TRANSITION", "У дизайну немає версії для рішення");
  }

  const now = new Date().toISOString();
  const expectedDesignStatus = design.status;

  if (plan.versionStatus) {
    const { data: moved, error } = await admin
      .from("design_versions")
      .update({
        status: plan.versionStatus,
        published_at: plan.versionStatus === "published" ? now : null,
        rejection_reason: plan.versionStatus === "rejected" ? plan.reason : null
      })
      .eq("id", version.id)
      .eq("status", "pending_moderation")
      .select("id");
    if (error) fail("Failed to update design version", error);
    if (((moved ?? []) as unknown[]).length === 0) {
      throw new AppError(409, "INVALID_STATUS_TRANSITION", "Версію вже розглянуто");
    }
  }

  let updatedDesign: DesignRow;
  if (body.action === "approve") {
    // Схвалену версію сам публікує тригер design_versions_sync_design: ставить
    // status, current_version_id і published_at та очищає причини. Другий UPDATE
    // тут зайвий (він би не знайшов рядок зі статусом pending_moderation).
    const { data, error } = await admin
      .from("designs")
      .select("*")
      .eq("id", design.id)
      .maybeSingle();
    if (error || !data) fail("Failed to reload design", error);
    updatedDesign = data as unknown as DesignRow;
    if (updatedDesign.status !== "published" || updatedDesign.current_version_id !== version.id) {
      console.error("Design was not published by the version trigger", design.id);
    }
  } else {
    const designPatch: Record<string, unknown> = { status: plan.designStatus };
    if (body.action === "reject") designPatch.rejection_reason = plan.reason;
    else if (body.action === "hide") designPatch.hidden_reason = plan.reason;
    else designPatch.hidden_reason = null;

    const { data: updated, error: updateError } = await admin
      .from("designs")
      .update(designPatch)
      .eq("id", design.id)
      .eq("status", expectedDesignStatus)
      .select("*");
    const updatedRows = (updated ?? []) as unknown as DesignRow[];
    if (updateError || updatedRows.length === 0) {
      if (plan.versionStatus) {
        // Повертаємо версію в чергу, щоб дизайн і версія не розійшлися.
        await admin
          .from("design_versions")
          .update({ status: "pending_moderation", published_at: null, rejection_reason: null })
          .eq("id", version.id);
      }
      if (updateError) fail("Failed to update design", updateError);
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Статус дизайну змінився, спробуйте ще раз"
      );
    }
    updatedDesign = updatedRows[0];
  }

  const { error: logError } = await admin.from("moderation_logs").insert({
    target_type: "design",
    design_id: design.id,
    design_version_id: version.id,
    moderator_id: moderatorId,
    action: plan.logAction,
    reason: plan.reason,
    notes: body.notes ?? null
  });
  if (logError) console.error("Failed to write moderation log", logError);

  await notify(admin, design.author_id, "moderation", plan.notification.title, plan.notification.body, {
    designId: design.id,
    versionId: version.id,
    action: plan.logAction
  });
  if (plan.logAction === "approved") {
    await sendUserEmail(admin, env, design.author_id, "moderation_approved", {
      designTitle: design.title ?? ""
    });
  } else if (plan.logAction === "rejected" || plan.logAction === "hidden") {
    await sendUserEmail(admin, env, design.author_id, "moderation_rejected", {
      reason: plan.reason ?? ""
    });
  }

  return updatedDesign;
}

moderation.post("/moderation/designs/:designId/decision", async (c) => {
  const body = await parseJson(c, designDecisionSchema);
  const admin = adminClient(c.env);
  const design = await loadDesignRow(admin, c.req.param("designId"));

  const updated = await applyDesignDecision(admin, c.get("user").id, design, body, c.env);
  const [item] = await loadModerationDesigns(admin, [updated], c.get("user"));
  if (!item) throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  return c.json(item);
});

// ---------------------------------------------------------------------------
// Замовлення

moderation.get("/moderation/orders", async (c) => {
  const parsed = orderListQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid moderation query");
  }
  const { page, limit, status } = parsed.data;
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  const { data, error, count } = await admin
    .from("orders")
    .select("*", { count: "exact" })
    .eq("status", status)
    .order("created_at", { ascending: true })
    .range(from, from + limit - 1);
  if (error) fail("Failed to list moderation orders", error);

  const orders = (data ?? []) as unknown as OrderRow[];
  const orderIds = orders.map((order) => order.id);

  const [items, payments] =
    orderIds.length > 0
      ? await Promise.all([
          admin.from("order_items").select("order_id,design_id").in("order_id", orderIds),
          admin
            .from("payments")
            .select("*")
            .in("order_id", orderIds)
            .order("created_at", { ascending: false })
        ])
      : [
          { data: [], error: null },
          { data: [], error: null }
        ];
  if (items.error) fail("Failed to load order items", items.error);
  if (payments.error) fail("Failed to load order payments", payments.error);

  const itemRows = (items.data ?? []) as unknown as Array<{
    order_id: string;
    design_id: string | null;
  }>;
  const designIds = [...new Set(itemRows.map((item) => item.design_id).filter(Boolean))] as string[];
  const designRows =
    designIds.length > 0
      ? await admin.from("designs").select("*").in("id", designIds)
      : { data: [], error: null };
  if (designRows.error) fail("Failed to load order designs", designRows.error);
  const designs = await mapDesigns(
    admin,
    (designRows.data ?? []) as unknown as DesignRow[],
    c.get("user")
  );
  const designById = new Map(designs.map((design) => [design.id, design]));

  const latestPayment = new Map<string, PaymentRow>();
  for (const payment of (payments.data ?? []) as unknown as PaymentRow[]) {
    if (!latestPayment.has(payment.order_id)) latestPayment.set(payment.order_id, payment);
  }

  const total = count ?? 0;
  return c.json({
    items: orders.map((order) => {
      const own = itemRows.filter((item) => item.order_id === order.id);
      const orderDesignIds = [...new Set(own.map((item) => item.design_id).filter(Boolean))] as string[];
      const payment = latestPayment.get(order.id);
      return {
        ...mapSummary(order, own.length),
        designs: orderDesignIds.flatMap((id) => designById.get(id) ?? []),
        paymentStatus: order.payment_status,
        payment: payment ? mapPayment(payment) : null
      };
    }),
    page,
    limit,
    total,
    hasMore: from + orders.length < total
  });
});

moderation.post("/moderation/orders/:orderId/decision", async (c) => {
  const body = await parseJson(c, orderDecisionSchema);
  const actor = c.get("user");
  const admin = adminClient(c.env);
  const orderId = c.req.param("orderId");

  return runIdempotent(c, "POST /moderation/orders/{id}/decision", body, async () => {
    const { data, error } = await admin
      .from("orders")
      .select("id,order_number,user_id,status")
      .eq("id", orderId)
      .maybeSingle();
    if (error) fail("Failed to load order", error);
    const order = data as unknown as {
      id: string;
      order_number: string;
      user_id: string;
      status: string;
    } | null;
    if (!order) throw new AppError(404, "NOT_FOUND", "Замовлення не знайдено");

    const plan = planOrderDecision(order.status, body.action, body.reason);
    const now = new Date().toISOString();
    const patch =
      plan.toStatus === "refunded"
        ? {
            status: "refunded",
            payment_status: "refunded",
            refunded_at: now,
            cancellation_reason: plan.reason
          }
        : { status: "in_production" };

    const { data: moved, error: moveError } = await admin
      .from("orders")
      .update(patch)
      .eq("id", order.id)
      .eq("status", "on_moderation")
      .select("id")
      .maybeSingle();
    if (moveError) fail("Failed to update order", moveError);
    if (!moved) {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Статус замовлення змінився, спробуйте ще раз"
      );
    }

    // Те саме, що й при поверненні з адмінки: платіж, бонуси авторів, лічильники й склад.
    if (plan.toStatus === "refunded") await applyRefund(admin, order.id, c.env);
    if (plan.toStatus === "in_production") await ensurePrintJob(admin, order.id);

    await admin.from("order_status_history").insert({
      order_id: order.id,
      from_status: "on_moderation",
      to_status: plan.toStatus,
      changed_by: actor.id,
      note: plan.reason
    });

    // CHECK у moderation_logs: для target_type = order design_id порожній, тож один запис на замовлення.
    const { error: logError } = await admin.from("moderation_logs").insert({
      target_type: "order",
      order_id: order.id,
      moderator_id: actor.id,
      action: plan.logAction,
      reason: plan.reason
    });
    if (logError) console.error("Failed to write moderation log", logError);

    await notify(
      admin,
      order.user_id,
      "order_status",
      plan.toStatus === "in_production" ? "Макет схвалено" : "Замовлення скасовано",
      plan.toStatus === "in_production"
        ? `Макет замовлення ${order.order_number} схвалено, починаємо друк`
        : `Замовлення ${order.order_number} відхилено: ${plan.reason}. Кошти буде повернено`,
      { orderId: order.id, status: plan.toStatus }
    );
    if (plan.toStatus === "refunded") {
      await sendUserEmail(admin, c.env, order.user_id, "moderation_rejected", {
        orderNumber: order.order_number,
        reason: plan.reason ?? ""
      });
    } else {
      await sendUserEmail(admin, c.env, order.user_id, "moderation_approved", {
        orderNumber: order.order_number
      });
    }

    return { status: 200 as const, body: await loadAdminOrder(admin, order.id) };
  }, false);
});

// ---------------------------------------------------------------------------
// Скарги

moderation.get("/moderation/reports", async (c) => {
  const parsed = reportListQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid moderation query");
  }
  const { page, limit, status } = parsed.data;
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin.from("design_reports").select("*", { count: "exact" });
  if (status) query = query.eq("status", status);
  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);
  if (error) fail("Failed to list reports", error);

  const rows = (data ?? []) as unknown as ReportRow[];
  const items = await mapReports(admin, rows);
  const total = count ?? 0;
  return c.json({ items, page, limit, total, hasMore: from + rows.length < total });
});

async function mapReports(admin: SupabaseClient, rows: ReportRow[]) {
  if (rows.length === 0) return [];
  const designIds = [...new Set(rows.map((row) => row.design_id))];
  const reporterIds = [...new Set(rows.map((row) => row.reporter_id))];
  const [designs, reporters] = await Promise.all([
    admin.from("designs").select("id,title").in("id", designIds),
    admin.from("users").select("id,full_name").in("id", reporterIds)
  ]);
  if (designs.error) fail("Failed to load report designs", designs.error);
  if (reporters.error) fail("Failed to load report authors", reporters.error);

  const titles = new Map(
    ((designs.data ?? []) as unknown as Array<{ id: string; title: string | null }>).map((design) => [
      design.id,
      design.title
    ])
  );
  const names = new Map(
    ((reporters.data ?? []) as unknown as Array<{ id: string; full_name: string }>).map((user) => [
      user.id,
      user.full_name
    ])
  );
  return rows.map((row) =>
    mapReport(row, {
      designTitle: titles.get(row.design_id) ?? null,
      reporterName: names.get(row.reporter_id) ?? ""
    })
  );
}

moderation.post("/moderation/reports/:reportId/resolve", async (c) => {
  const body = await parseJson(c, resolveReportSchema);
  const actor = c.get("user");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("design_reports")
    .select("*")
    .eq("id", c.req.param("reportId"))
    .maybeSingle();
  if (error) fail("Failed to load report", error);
  const report = data as unknown as ReportRow | null;
  if (!report) throw new AppError(404, "NOT_FOUND", "Скаргу не знайдено");

  const plan = planReportResolution(report.status, body.action);
  const now = new Date().toISOString();

  const { data: closed, error: closeError } = await admin
    .from("design_reports")
    .update({
      status: plan.status,
      resolution_action: plan.resolutionAction,
      resolution_note: body.note ?? null,
      resolved_by: actor.id,
      resolved_at: now
    })
    .eq("id", report.id)
    .in("status", ["open", "reviewing"])
    .select("*");
  if (closeError) fail("Failed to resolve report", closeError);
  const closedRows = (closed ?? []) as unknown as ReportRow[];
  if (closedRows.length === 0) {
    throw new AppError(409, "CONFLICT", "Скаргу вже закрито");
  }

  if (plan.hideDesign) {
    const { data: designData, error: designError } = await admin
      .from("designs")
      .select("*")
      .eq("id", report.design_id)
      .is("deleted_at", null)
      .maybeSingle();
    if (designError) fail("Failed to load design", designError);
    const design = designData as unknown as DesignRow | null;

    // Дизайн міг уже бути прихованим або знятим: скаргу все одно закрито, дизайн не чіпаємо.
    if (design && design.status === "published") {
      try {
        await applyDesignDecision(admin, actor.id, design, {
          action: "hide",
          reason: body.note?.trim() || "Прихований за скаргою",
          notes: `Скарга ${report.id}`
        }, c.env);
      } catch (decisionError) {
        // Не лишаємо скаргу закритою без дії: відкриваємо її знову.
        await admin
          .from("design_reports")
          .update({
            status: report.status,
            resolution_action: "none",
            resolution_note: null,
            resolved_by: null,
            resolved_at: null
          })
          .eq("id", report.id);
        throw decisionError;
      }
    }
  }

  await notify(
    admin,
    report.reporter_id,
    "report",
    "Скаргу розглянуто",
    plan.hideDesign
      ? "Дякуємо! Дизайн, на який ви скаржились, приховано"
      : "Дякуємо за звернення. Порушень не виявлено",
    { reportId: report.id, designId: report.design_id }
  );
  await sendUserEmail(admin, c.env, report.reporter_id, "report_resolved", {
    hidden: plan.hideDesign,
    reportId: report.id
  });

  const [mapped] = await mapReports(admin, closedRows);
  return c.json(mapped);
});
