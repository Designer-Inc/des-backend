// Черга друку (FR-41, FR-42): print_jobs замовлення, плоска й згрупована
// черга позицій, файли друку (direct / mirrored). Доступ: admin, super_admin.
import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { writeAudit } from "../lib/audit";
import { AppError } from "../lib/errors";
import { runIdempotent } from "../lib/idempotency";
import { isPng, PngUnsupportedError } from "../lib/png-mirror";
import {
  PRINT_FILE_COLUMNS,
  PRINT_JOB_COLUMNS,
  addPrintFileSchema,
  canRetry,
  decideEnqueue,
  errorText,
  groupPrintQueue,
  mapPrintFile,
  mapPrintJob,
  mapQueueRow,
  printQueueGroupsQuery,
  printQueueQuery,
  type PrintFileRow,
  type PrintJobRow,
  type PrintQueueRow
} from "../lib/print-queue";
import {
  createMirroredFile,
  jobFailureMessage,
  renderOrderPrintFiles,
  supabasePrintStore
} from "../lib/print-renderer";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth, requireRole } from "../middleware/auth";

export const adminPrint = new Hono<AppEnv>();

const guard = [requireAuth, requireRole("admin", "super_admin")] as const;
adminPrint.use("/admin/orders/:orderId/print-jobs", ...guard);
adminPrint.use("/admin/print-jobs/*", ...guard);
adminPrint.use("/admin/print-queue", ...guard);
adminPrint.use("/admin/print-queue/*", ...guard);
adminPrint.use("/admin/order-items/*", ...guard);

function parseId(raw: string, what: string): string {
  const id = z.guid().safeParse(raw);
  if (!id.success) throw new AppError(404, "NOT_FOUND", `${what} not found`);
  return id.data;
}

function parseQuery<T extends z.ZodType>(schema: T, query: Record<string, string>): z.infer<T> {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Invalid query",
      parsed.error.issues.map((issue) => ({
        field: issue.path.map(String).join(".") || undefined,
        message: issue.message
      }))
    );
  }
  return parsed.data;
}

function fail(message: string, error: unknown): AppError {
  console.error(message, error);
  return new AppError(500, "INTERNAL_ERROR", message);
}

async function loadOrder(admin: SupabaseClient, orderId: string) {
  const { data, error } = await admin.from("orders").select("id,status").eq("id", orderId).maybeSingle();
  if (error) throw fail("Failed to load order", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Order not found");
  return data as { id: string; status: string };
}

async function latestJob(admin: SupabaseClient, orderId: string): Promise<PrintJobRow | null> {
  const { data, error } = await admin
    .from("print_jobs")
    .select(PRINT_JOB_COLUMNS)
    .eq("order_id", orderId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw fail("Failed to load print jobs", error);
  return (data as PrintJobRow | null) ?? null;
}

/**
 * Виконує job: забирає його (умовне оновлення, щоб два адміни не рендерили
 * одночасно), готує файли й ставить `ready` або `failed`.
 *
 * shortcut: окремого воркера немає, stub-рендер швидкий і виконується
 * у запиті. Повторів із backoff (3 спроби за PRODUCT_SPEC 10.4) теж немає:
 * детермінована помилка від повторів не зникає, тож невдалий job лишається
 * `failed` із текстом, а адмін запускає `retry`.
 */
async function runJob(admin: SupabaseClient, job: PrintJobRow, actorId: string): Promise<PrintJobRow> {
  const startedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await admin
    .from("print_jobs")
    .update({
      status: "processing",
      attempts: job.attempts + 1,
      started_at: startedAt,
      completed_at: null,
      last_error: null
    })
    .eq("id", job.id)
    .eq("status", job.status)
    .eq("attempts", job.attempts)
    .select(PRINT_JOB_COLUMNS)
    .maybeSingle();
  if (claimError) throw fail("Failed to start print job", claimError);
  if (!claimed) throw new AppError(409, "CONFLICT", "Print job was changed by someone else");

  let status: "ready" | "failed" = "ready";
  let lastError: string | null = null;
  try {
    const result = await renderOrderPrintFiles(supabasePrintStore(admin, actorId), job.order_id, job.id);
    lastError = jobFailureMessage(result);
    if (lastError) status = "failed";
  } catch (error) {
    console.error("Print render failed", { jobId: job.id, error });
    status = "failed";
    lastError = errorText(error);
  }

  const { data: finished, error: finishError } = await admin
    .from("print_jobs")
    .update({ status, last_error: lastError, completed_at: new Date().toISOString() })
    .eq("id", job.id)
    .eq("status", "processing")
    .select(PRINT_JOB_COLUMNS)
    .maybeSingle();
  if (finishError || !finished) throw fail("Failed to finish print job", finishError);
  return finished as PrintJobRow;
}

// --- Print jobs ----------------------------------------------------------------

adminPrint.get("/admin/orders/:orderId/print-jobs", async (c) => {
  const orderId = parseId(c.req.param("orderId"), "Order");
  const admin = adminClient(c.env);
  await loadOrder(admin, orderId);

  const { data, error } = await admin
    .from("print_jobs")
    .select(PRINT_JOB_COLUMNS)
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });
  if (error) throw fail("Failed to load print jobs", error);
  return c.json({ items: ((data ?? []) as PrintJobRow[]).map(mapPrintJob) });
});

adminPrint.post("/admin/orders/:orderId/print-jobs", async (c) => {
  const orderId = parseId(c.req.param("orderId"), "Order");
  const admin = adminClient(c.env);
  const actor = c.get("user");

  const order = await loadOrder(admin, orderId);
  const latest = await latestJob(admin, orderId);
  const decision = decideEnqueue(order.status, latest, new Date());
  if (decision.action === "conflict") throw new AppError(409, "CONFLICT", decision.message);

  let job: PrintJobRow;
  if (decision.action === "run") {
    job = latest as PrintJobRow;
  } else {
    const { data, error } = await admin
      .from("print_jobs")
      .insert({ order_id: orderId, status: "queued" })
      .select(PRINT_JOB_COLUMNS)
      .single();
    // Унікальний індекс на активний job: другий паралельний запит програє.
    if (error?.code === "23505") {
      throw new AppError(409, "CONFLICT", "Order already has an active print job");
    }
    if (error || !data) throw fail("Failed to queue print job", error);
    job = data as PrintJobRow;
  }

  const finished = await runJob(admin, job, actor.id);
  await writeAudit(admin, {
    actorId: actor.id,
    action: "print_job.run",
    entityType: "print_job",
    entityId: finished.id,
    after: { orderId, status: finished.status, attempts: finished.attempts }
  });
  return c.json(mapPrintJob(finished), 202);
});

adminPrint.post("/admin/print-jobs/:jobId/retry", async (c) => {
  const jobId = parseId(c.req.param("jobId"), "Print job");
  const admin = adminClient(c.env);
  const actor = c.get("user");

  const { data, error } = await admin.from("print_jobs").select(PRINT_JOB_COLUMNS).eq("id", jobId).maybeSingle();
  if (error) throw fail("Failed to load print job", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Print job not found");
  const job = data as PrintJobRow;

  if (!canRetry(job, new Date())) {
    throw new AppError(409, "CONFLICT", `Print job in status "${job.status}" cannot be retried`);
  }

  const finished = await runJob(admin, job, actor.id);
  await writeAudit(admin, {
    actorId: actor.id,
    action: "print_job.retry",
    entityType: "print_job",
    entityId: finished.id,
    before: { status: job.status, attempts: job.attempts },
    after: { status: finished.status, attempts: finished.attempts }
  });
  return c.json(mapPrintJob(finished), 202);
});

// --- Черга ---------------------------------------------------------------------

adminPrint.get("/admin/print-queue", async (c) => {
  const { page, limit, fabricType, color, size, printJobStatus } = parseQuery(printQueueQuery, c.req.query());
  const admin = adminClient(c.env);
  const offset = (page - 1) * limit;

  const call = (rowLimit: number, rowOffset: number) =>
    admin.rpc("admin_print_queue", {
      p_fabric: fabricType ?? null,
      p_color: color ?? null,
      p_size: size ?? null,
      p_job_status: printJobStatus ?? null,
      p_limit: rowLimit,
      p_offset: rowOffset
    });

  const { data, error } = await call(limit, offset);
  if (error) throw fail("Failed to load print queue", error);
  const rows = (data ?? []) as PrintQueueRow[];

  // Сторінка за межами черги не має total_count: беремо його з першої сторінки.
  let total = rows.length > 0 ? Number(rows[0]!.total_count ?? rows.length) : 0;
  if (rows.length === 0 && offset > 0) {
    const first = await call(1, 0);
    if (first.error) throw fail("Failed to load print queue", first.error);
    const firstRows = (first.data ?? []) as PrintQueueRow[];
    total = firstRows.length > 0 ? Number(firstRows[0]!.total_count ?? 0) : 0;
  }

  return c.json({
    items: rows.map(mapQueueRow),
    page,
    limit,
    total,
    hasMore: offset + limit < total
  });
});

adminPrint.get("/admin/print-queue/groups", async (c) => {
  const { groupBy } = parseQuery(printQueueGroupsQuery, c.req.query());
  const { data, error } = await adminClient(c.env).rpc("admin_print_queue", {
    p_fabric: null,
    p_color: null,
    p_size: null,
    p_job_status: null,
    p_limit: null,
    p_offset: 0
  });
  if (error) throw fail("Failed to load print queue", error);
  return c.json({ groups: groupPrintQueue((data ?? []) as PrintQueueRow[], groupBy) });
});

// --- Файли друку ---------------------------------------------------------------

async function loadOrderItem(admin: SupabaseClient, orderItemId: string) {
  const { data, error } = await admin
    .from("order_items")
    .select("id,design_version_id")
    .eq("id", orderItemId)
    .maybeSingle();
  if (error) throw fail("Failed to load order item", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Order item not found");
  return data as { id: string; design_version_id: string | null };
}

adminPrint.get("/admin/order-items/:orderItemId/print-files", async (c) => {
  const orderItemId = parseId(c.req.param("orderItemId"), "Order item");
  const admin = adminClient(c.env);
  const item = await loadOrderItem(admin, orderItemId);

  const { data, error } = await admin
    .from("print_files")
    .select(PRINT_FILE_COLUMNS)
    .eq("order_item_id", orderItemId)
    .order("personalization_index", { ascending: true })
    .order("kind", { ascending: true });
  if (error) throw fail("Failed to load print files", error);
  return c.json({
    items: ((data ?? []) as PrintFileRow[]).map((row) => mapPrintFile(row, item.design_version_id))
  });
});

adminPrint.post("/admin/order-items/:orderItemId/print-files", async (c) => {
  const orderItemId = parseId(c.req.param("orderItemId"), "Order item");
  const body = await parseJson(c, addPrintFileSchema);
  const admin = adminClient(c.env);
  const actor = c.get("user");

  return runIdempotent(c, "POST /admin/order-items/{id}/print-files", { orderItemId, ...body }, async () => {
    const item = await loadOrderItem(admin, orderItemId);

    const { data: fileData, error: fileError } = await admin
      .from("files")
      .select("id,kind,status,original_name,dpi,metadata")
      .eq("id", body.fileId)
      .is("deleted_at", null)
      .maybeSingle();
    if (fileError) throw fail("Failed to load file", fileError);
    const file = fileData as {
      id: string;
      kind: string;
      status: string;
      original_name: string;
      dpi: number | null;
      metadata: { dataBase64?: string } | null;
    } | null;
    if (!file || file.status !== "ready" || file.kind !== "print_file") {
      throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", [
        { field: "fileId", message: "File must exist, be ready and have kind print_file" }
      ]);
    }

    const store = supabasePrintStore(admin, actor.id);
    await store.upsertPrintFile({
      orderItemId,
      printJobId: null,
      kind: body.kind,
      personalizationIndex: body.personalizationIndex,
      personalizedName: body.personalizedName ?? null,
      fileId: file.id,
      status: "ready",
      error: null
    });

    // FR-42: дзеркальна версія прямого файлу генерується автоматично. Існуючий
    // mirrored не чіпаємо: його міг додати адмін уручну.
    if (body.kind === "direct") {
      const { data: existing, error: existingError } = await admin
        .from("print_files")
        .select("id")
        .eq("order_item_id", orderItemId)
        .eq("kind", "mirrored")
        .eq("personalization_index", body.personalizationIndex)
        .maybeSingle();
      if (existingError) throw fail("Failed to load print files", existingError);

      if (!existing) {
        let mirroredFileId: string | null = null;
        let mirrorError: string | null = null;
        try {
          const sourceFile = await store.readFile(file.id);
          if (!sourceFile?.bytes || !isPng(sourceFile.bytes)) {
            throw new PngUnsupportedError("Автоматичне віддзеркалення підтримує лише PNG: додайте mirrored файл вручну");
          }
          mirroredFileId = (
            await createMirroredFile(store, {
              bytes: sourceFile.bytes,
              originalName: file.original_name,
              dpi: file.dpi
            })
          ).fileId;
        } catch (error) {
          mirrorError = errorText(error);
        }

        await store.upsertPrintFile({
          orderItemId,
          printJobId: null,
          kind: "mirrored",
          personalizationIndex: body.personalizationIndex,
          personalizedName: body.personalizedName ?? null,
          fileId: mirroredFileId,
          status: mirroredFileId ? "ready" : "failed",
          error: mirrorError
        });
      }
    }

    const { data: saved, error: savedError } = await admin
      .from("print_files")
      .select(PRINT_FILE_COLUMNS)
      .eq("order_item_id", orderItemId)
      .eq("kind", body.kind)
      .eq("personalization_index", body.personalizationIndex)
      .single();
    if (savedError || !saved) throw fail("Failed to load print file", savedError);

    await writeAudit(admin, {
      actorId: actor.id,
      action: "print_file.add",
      entityType: "print_file",
      entityId: (saved as PrintFileRow).id,
      after: { orderItemId, kind: body.kind, fileId: file.id, personalizationIndex: body.personalizationIndex }
    });

    return { status: 201 as const, body: mapPrintFile(saved as PrintFileRow, item.design_version_id) };
  });
});
