// Користувачі (FR-45): список і зміна ролі/статусу з записом в audit_logs.
// Доступ: admin, super_admin.
import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import {
  USER_COLUMNS,
  isLastAdminError,
  mapAdminUser,
  planUserUpdate,
  updateUserSchema,
  userListQuery,
  userSearchPhrase,
  type AdminUserRow
} from "../lib/admin-users";
import { writeAudit } from "../lib/audit";
import {
  COMPANY_PROFILE_COLUMNS,
  mapCompanyProfile,
  type CompanyProfileDto,
  type CompanyProfileRow
} from "../lib/company";
import { AppError } from "../lib/errors";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth, requireRole } from "../middleware/auth";

export const adminUsers = new Hono<AppEnv>();

adminUsers.use("/admin/users", requireAuth, requireRole("admin", "super_admin"));
adminUsers.use("/admin/users/*", requireAuth, requireRole("admin", "super_admin"));

function fail(message: string, error: unknown): AppError {
  console.error(message, error);
  return new AppError(500, "INTERNAL_ERROR", message);
}

/** Профілі компаній і лічильники для набору користувачів: 2 запити на сторінку, не по запиту на рядок. */
async function loadExtras(admin: SupabaseClient, ids: string[]) {
  const companies = new Map<string, CompanyProfileDto>();
  const counts = new Map<string, { orders: number; designs: number }>();
  if (ids.length === 0) return { companies, counts };

  const [companyResult, countResult] = await Promise.all([
    admin.from("company_profiles").select(COMPANY_PROFILE_COLUMNS).in("user_id", ids),
    admin.rpc("admin_user_counts", { p_user_ids: ids })
  ]);
  if (companyResult.error) throw fail("Failed to load company profiles", companyResult.error);
  if (countResult.error) throw fail("Failed to load user counts", countResult.error);

  for (const row of (companyResult.data ?? []) as CompanyProfileRow[]) {
    companies.set(row.user_id, mapCompanyProfile(row));
  }
  for (const row of (countResult.data ?? []) as {
    user_id: string;
    orders_count: number | string;
    designs_count: number | string;
  }[]) {
    counts.set(row.user_id, { orders: Number(row.orders_count), designs: Number(row.designs_count) });
  }
  return { companies, counts };
}

function toDto(
  row: AdminUserRow,
  extras: Awaited<ReturnType<typeof loadExtras>>
) {
  return mapAdminUser(row, extras.companies.get(row.id) ?? null, extras.counts.get(row.id) ?? { orders: 0, designs: 0 });
}

adminUsers.get("/admin/users", async (c) => {
  const parsed = userListQuery.safeParse(c.req.query());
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
  const { page, limit, q, role, status } = parsed.data;
  const offset = (page - 1) * limit;
  const admin = adminClient(c.env);

  let query = admin.from("users").select(USER_COLUMNS, { count: "exact" });
  if (role) query = query.eq("role", role);
  if (status) query = query.eq("status", status);
  if (q) {
    const phrase = userSearchPhrase(q);
    if (!phrase) return c.json({ items: [], page, limit, total: 0, hasMore: false });
    query = query.or(`email.ilike.%${phrase}%,full_name.ilike.%${phrase}%`);
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1);
  if (error) throw fail("Failed to load users", error);

  const rows = (data ?? []) as unknown as AdminUserRow[];
  const extras = await loadExtras(admin, rows.map((row) => row.id));
  const total = count ?? 0;
  return c.json({
    items: rows.map((row) => toDto(row, extras)),
    page,
    limit,
    total,
    hasMore: offset + limit < total
  });
});

adminUsers.patch("/admin/users/:userId", async (c) => {
  const userId = z.guid().safeParse(c.req.param("userId"));
  if (!userId.success) throw new AppError(404, "NOT_FOUND", "User not found");
  const input = await parseJson(c, updateUserSchema);
  const admin = adminClient(c.env);
  const actor = c.get("user");

  const { data, error } = await admin.from("users").select(USER_COLUMNS).eq("id", userId.data).maybeSingle();
  if (error) throw fail("Failed to load user", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "User not found");
  const before = data as unknown as AdminUserRow;

  const plan = planUserUpdate(actor.id, before, input);

  let current = before;
  if (plan.changes.length > 0) {
    // Умовне оновлення: якщо інший адмін змінив цього користувача між читанням і записом, нічого не затираємо.
    const { data: updated, error: updateError } = await admin
      .from("users")
      .update({ ...plan.patch, updated_at: new Date().toISOString() })
      .eq("id", before.id)
      .eq("role", before.role)
      .eq("status", before.status)
      .select(USER_COLUMNS)
      .maybeSingle();
    if (updateError) {
      if (isLastAdminError(updateError)) {
        throw new AppError(409, "CONFLICT", "Cannot remove or block the last active administrator");
      }
      throw fail("Failed to update user", updateError);
    }
    if (!updated) {
      throw new AppError(409, "CONFLICT", "User was changed by someone else, reload and try again");
    }
    current = updated as unknown as AdminUserRow;

    for (const change of plan.changes) {
      await writeAudit(admin, {
        actorId: actor.id,
        action: change.action,
        entityType: "user",
        entityId: before.id,
        before: change.before,
        after: change.after
      });
    }
  }

  return c.json(toDto(current, await loadExtras(admin, [current.id])));
});
