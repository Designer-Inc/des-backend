// Чиста логіка черги друку (FR-41, FR-42): стан job, групування черги,
// схеми запитів і мапінг рядків БД у відповіді API.
import { z } from "zod";
import { fileUrl } from "./file-url";

export type PrintJobStatus = "queued" | "processing" | "ready" | "failed";
export type PrintFileKind = "direct" | "mirrored";

/** Job у `processing` довше цього вважаємо завислим (воркер упав посеред рендеру). */
export const STALE_PROCESSING_MS = 10 * 60 * 1000;

export interface PrintJobRow {
  id: string;
  order_id: string;
  status: PrintJobStatus;
  attempts: number;
  last_error: string | null;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export const PRINT_JOB_COLUMNS =
  "id,order_id,status,attempts,last_error,queued_at,started_at,completed_at,created_at";

export function mapPrintJob(row: PrintJobRow) {
  return {
    id: row.id,
    orderId: row.order_id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at
  };
}

export function isStaleProcessing(job: Pick<PrintJobRow, "status" | "started_at">, now: Date): boolean {
  if (job.status !== "processing" || !job.started_at) return false;
  return now.getTime() - new Date(job.started_at).getTime() > STALE_PROCESSING_MS;
}

export type EnqueueDecision =
  | { action: "create" }
  | { action: "run"; reason: "queued" | "stale" }
  | { action: "conflict"; message: string };

/**
 * Що робити на `POST /admin/orders/{id}/print-jobs`, коли відомі статус
 * замовлення й останній job:
 * - не `in_production`: друкувати нічого (409);
 * - останній job `queued`: його поставила оплата, але воркера немає, тож
 *   запускаємо саме його, а не створюємо другий (унікальний індекс не дав би);
 * - `processing`: хтось уже рендерить (409), якщо не завис;
 * - інакше новий job (після `ready` це повторна генерація, після `failed` нова спроба з чистою історією).
 */
export function decideEnqueue(
  orderStatus: string,
  latest: Pick<PrintJobRow, "status" | "started_at"> | null,
  now: Date
): EnqueueDecision {
  if (orderStatus !== "in_production") {
    return { action: "conflict", message: "Order must be in production to be queued for printing" };
  }
  if (!latest) return { action: "create" };
  if (latest.status === "queued") return { action: "run", reason: "queued" };
  if (latest.status === "processing") {
    return isStaleProcessing(latest, now)
      ? { action: "run", reason: "stale" }
      : { action: "conflict", message: "Print job is already being processed" };
  }
  return { action: "create" };
}

/** Повторити можна `failed` job і завислий `processing`. */
export function canRetry(job: Pick<PrintJobRow, "status" | "started_at">, now: Date): boolean {
  return job.status === "failed" || isStaleProcessing(job, now);
}

/** Текст помилки для `print_jobs.last_error` і `print_files.error`: без стеку, не довший за 500 символів. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").trim().slice(0, 500) || "Unknown error";
}

// --- Файли друку ---------------------------------------------------------------

export interface PrintFileRow {
  id: string;
  order_item_id: string;
  kind: PrintFileKind;
  status: "pending" | "ready" | "failed";
  personalized_name: string | null;
  personalization_index: number;
  file_id: string | null;
  error: string | null;
  created_at: string;
}

export const PRINT_FILE_COLUMNS =
  "id,order_item_id,kind,status,personalized_name,personalization_index,file_id,error,created_at";

export function mapPrintFile(row: PrintFileRow, designVersionId: string | null) {
  return {
    id: row.id,
    orderItemId: row.order_item_id,
    designVersionId,
    kind: row.kind,
    status: row.status,
    personalizedName: row.personalized_name,
    personalizationIndex: row.personalization_index,
    fileUrl: row.status === "ready" && row.file_id ? fileUrl(row.file_id) : null,
    error: row.error,
    createdAt: row.created_at
  };
}

export const addPrintFileSchema = z.object({
  fileId: z.guid(),
  kind: z.enum(["direct", "mirrored"]),
  personalizedName: z.string().trim().min(1).max(200).nullish(),
  personalizationIndex: z.number().int().min(0).max(100_000).default(0)
});

export type AddPrintFileInput = z.infer<typeof addPrintFileSchema>;

// --- Черга ---------------------------------------------------------------------

export interface PrintQueueRow {
  order_id: string;
  order_number: string;
  order_item_id: string;
  product_name: string;
  variant_name: string;
  fabric_type: string | null;
  color_name: string;
  size: string;
  quantity: number;
  design_title: string | null;
  preview_file_id: string | null;
  print_job_status: PrintJobStatus | null;
  ready_files: number;
  total_files: number;
  total_count?: number | string;
}

export function mapQueueRow(row: PrintQueueRow) {
  return {
    orderId: row.order_id,
    orderNumber: row.order_number,
    orderItemId: row.order_item_id,
    productName: row.product_name,
    variantName: row.variant_name,
    fabricType: row.fabric_type,
    colorName: row.color_name,
    size: row.size,
    quantity: row.quantity,
    designTitle: row.design_title,
    previewUrl: row.preview_file_id ? fileUrl(row.preview_file_id) : null,
    printJobStatus: row.print_job_status ?? undefined,
    readyFiles: row.ready_files,
    totalFiles: row.total_files
  };
}

export const printQueueQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  fabricType: z.string().trim().min(1).max(100).optional(),
  color: z.string().trim().min(1).max(100).optional(),
  size: z.string().trim().min(1).max(50).optional(),
  printJobStatus: z.enum(["queued", "processing", "ready", "failed"]).optional()
});

export const GROUP_BY = ["fabric", "color", "size", "product"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

export const printQueueGroupsQuery = z.object({
  groupBy: z.enum(GROUP_BY).default("fabric")
});

export interface PrintQueueGroup {
  key: string;
  label: string;
  count: number;
  orderItemIds: string[];
}

const NO_FABRIC_LABEL = "Тканину не вказано";

function groupKeyAndLabel(row: PrintQueueRow, groupBy: GroupBy): { key: string; label: string } {
  switch (groupBy) {
    case "fabric":
      return row.fabric_type
        ? { key: row.fabric_type.toLowerCase(), label: row.fabric_type }
        : { key: "none", label: NO_FABRIC_LABEL };
    case "color":
      return { key: row.color_name.toLowerCase(), label: row.color_name };
    case "size":
      return { key: row.size.toLowerCase(), label: row.size };
    case "product":
      return { key: row.product_name.toLowerCase(), label: row.product_name };
  }
}

/**
 * Групи позицій черги. `count`: кількість позицій замовлень у групі
 * (дорівнює довжині `orderItemIds`). Порядок: більші групи першими, за рівної
 * кількості за назвою.
 */
export function groupPrintQueue(rows: PrintQueueRow[], groupBy: GroupBy): PrintQueueGroup[] {
  const groups = new Map<string, PrintQueueGroup>();
  for (const row of rows) {
    const { key, label } = groupKeyAndLabel(row, groupBy);
    const group = groups.get(key) ?? { key, label, count: 0, orderItemIds: [] };
    group.count += 1;
    group.orderItemIds.push(row.order_item_id);
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, "uk")
  );
}
