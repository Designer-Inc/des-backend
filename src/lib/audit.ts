import type { SupabaseClient } from "@supabase/supabase-js";

export interface AuditEntry {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before?: unknown;
  after?: unknown;
}

/**
 * Запис в audit_logs (FR-45). Помилка запису лише логується: основна дія вже
 * виконана, і відкочувати її через збій журналу не можна.
 */
export async function writeAudit(admin: SupabaseClient, entry: AuditEntry): Promise<void> {
  const { error } = await admin.from("audit_logs").insert({
    actor_id: entry.actorId,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    before: entry.before ?? null,
    after: entry.after ?? null
  });
  if (error) {
    console.error("Failed to write audit log", { action: entry.action, error });
  }
}
