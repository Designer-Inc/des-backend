// Дашборд (FR-46) і журнал аудиту: схеми запитів і відповідей.
import { z } from "zod";
import { AppError } from "./errors";
import { fileUrl } from "./file-url";

/** Залишок, з якого варіант вважається таким, що закінчується (admin_stats.p_low_stock). */
export const LOW_STOCK_THRESHOLD = 5;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must look like YYYY-MM-DD").refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}, "not a real calendar date");

export const statsQuery = z
  .object({ from: day.optional(), to: day.optional() })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "from must not be after to",
    path: ["from"]
  });

/** Форма відповіді admin_stats: перевіряємо її, щоб зміна SQL не ламала контракт мовчки. */
export const adminStatsSchema = z.object({
  ordersToday: z.number().int(),
  ordersMonth: z.number().int(),
  revenueMonthMinor: z.number().int(),
  aovMinor: z.number().int(),
  pendingModerationDesigns: z.number().int(),
  pendingModerationOrders: z.number().int(),
  printJobsQueued: z.number().int(),
  printJobsFailed: z.number().int(),
  lowStockVariants: z.number().int(),
  topProducts: z.array(z.object({ id: z.string(), name: z.string(), orders: z.number().int() })),
  topDesigns: z.array(z.object({ id: z.string(), title: z.string(), orders: z.number().int() }))
});

export function parseStats(raw: unknown) {
  const parsed = adminStatsSchema.safeParse(raw);
  if (!parsed.success) {
    console.error("admin_stats returned an unexpected shape", parsed.error.issues);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load stats");
  }
  return parsed.data;
}

export const auditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  actorId: z.guid().optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
  from: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), "from must be a date-time")
    .optional()
});

export const AUDIT_COLUMNS =
  "id,action,entity_type,entity_id,before,after,created_at,actor:users(id,full_name,avatar_file_id)";

export interface AuditLogRow {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  created_at: string;
  actor: { id: string; full_name: string; avatar_file_id: string | null } | null;
}

export function mapAuditLog(row: AuditLogRow) {
  return {
    id: row.id,
    actor: row.actor
      ? {
          id: row.actor.id,
          fullName: row.actor.full_name,
          avatarUrl: row.actor.avatar_file_id ? fileUrl(row.actor.avatar_file_id) : null
        }
      : null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    before: row.before,
    after: row.after,
    createdAt: row.created_at
  };
}
