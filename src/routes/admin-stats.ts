// Дашборд (FR-46) і журнал аудиту (FR-45). Доступ: admin, super_admin.
import { Hono } from "hono";
import type { z } from "zod";
import type { AppEnv } from "../env";
import {
  AUDIT_COLUMNS,
  LOW_STOCK_THRESHOLD,
  auditQuery,
  mapAuditLog,
  parseStats,
  statsQuery,
  type AuditLogRow
} from "../lib/admin-stats";
import { AppError } from "../lib/errors";
import { adminClient } from "../lib/supabase";
import { requireAuth, requireRole } from "../middleware/auth";

export const adminStats = new Hono<AppEnv>();

adminStats.use("/admin/stats", requireAuth, requireRole("admin", "super_admin"));
adminStats.use("/admin/audit-logs", requireAuth, requireRole("admin", "super_admin"));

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

adminStats.get("/admin/stats", async (c) => {
  const { from, to } = parseQuery(statsQuery, c.req.query());
  const { data, error } = await adminClient(c.env).rpc("admin_stats", {
    p_from: from ?? null,
    p_to: to ?? null,
    p_low_stock: LOW_STOCK_THRESHOLD
  });
  if (error) {
    console.error("Failed to load admin stats", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load stats");
  }
  return c.json(parseStats(data));
});

adminStats.get("/admin/audit-logs", async (c) => {
  const { page, limit, actorId, entityType, from } = parseQuery(auditQuery, c.req.query());
  const offset = (page - 1) * limit;

  let query = adminClient(c.env).from("audit_logs").select(AUDIT_COLUMNS, { count: "exact" });
  if (actorId) query = query.eq("actor_id", actorId);
  if (entityType) query = query.eq("entity_type", entityType);
  if (from) query = query.gte("created_at", new Date(from).toISOString());

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) {
    console.error("Failed to load audit logs", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load audit logs");
  }

  const total = count ?? 0;
  return c.json({
    items: ((data ?? []) as unknown as AuditLogRow[]).map(mapAuditLog),
    page,
    limit,
    total,
    hasMore: offset + limit < total
  });
});
