import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { isLastAdminError } from "../lib/admin-users";
import { writeAudit } from "../lib/audit";
import {
  AUTH_BAN_DURATION,
  BONUS_COLUMNS,
  EARNINGS_ITEMS_LIMIT,
  deletedAuthEmail,
  mapAuthorStats,
  mapEarnings,
  type AuthorStatsRow,
  type BonusRow
} from "../lib/author";
import {
  COMPANY_PROFILE_COLUMNS,
  companyInputSchema,
  companyUpsertRow,
  mapCompanyProfile,
  type CompanyProfileRow
} from "../lib/company";
import { clearRefreshCookie } from "../lib/cookies";
import { AppError } from "../lib/errors";
import { adminClient } from "../lib/supabase";
import { loadUserProfile } from "../lib/user";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(30).nullish(),
  locale: z.enum(["uk", "en"]).optional(),
  avatarFileId: z.guid().nullish()
});

const notificationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  unreadOnly: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true")
});

const readSchema = z.object({ read: z.literal(true) });

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

function mapNotification(row: NotificationRow) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    data: row.data,
    readAt: row.read_at,
    createdAt: row.created_at
  };
}

export const users = new Hono<AppEnv>();

users.use("/users/me", requireAuth);
users.use("/users/me/*", requireAuth);
users.use("/notifications", requireAuth);
users.use("/notifications/*", requireAuth);

users.patch("/users/me", async (c) => {
  const body = await parseJson(c, profileSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const patch: Record<string, unknown> = {};
  if (body.fullName !== undefined) patch.full_name = body.fullName;
  if (body.phone !== undefined) patch.phone = body.phone;
  if (body.locale !== undefined) patch.locale = body.locale;
  if (body.avatarFileId !== undefined) {
    if (body.avatarFileId) {
      const { data, error } = await admin
        .from("files")
        .select("id,owner_id,status,kind")
        .eq("id", body.avatarFileId)
        .maybeSingle();
      if (error) {
        console.error("Failed to load avatar file", error);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to update profile");
      }
      const file = data as unknown as {
        owner_id: string;
        status: string;
        kind: string;
      } | null;
      if (!file || file.owner_id !== user.id || file.status !== "ready" || file.kind !== "avatar") {
        throw new AppError(422, "VALIDATION_ERROR", "Завантажте файл аватара", [
          { field: "avatarFileId", message: "must be an owned ready avatar file" }
        ]);
      }
    }
    patch.avatar_file_id = body.avatarFileId;
  }

  if (Object.keys(patch).length === 0) {
    return c.json(user);
  }

  const { error } = await admin.from("users").update(patch).eq("id", user.id);
  if (error) {
    console.error("Failed to update profile", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update profile");
  }

  return c.json(await loadUserProfile(admin, user.id));
});

users.get("/users/me/stats", async (c) => {
  const { data, error } = await adminClient(c.env).rpc("author_stats", { p_user_id: c.get("user").id });
  if (error) {
    console.error("Failed to load author stats", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load stats");
  }
  return c.json(mapAuthorStats(((data ?? []) as AuthorStatsRow[])[0]));
});

users.get("/users/me/earnings", async (c) => {
  const admin = adminClient(c.env);
  const userId = c.get("user").id;

  const [stats, bonuses] = await Promise.all([
    admin.rpc("author_stats", { p_user_id: userId }),
    admin
      .from("author_bonuses")
      .select(BONUS_COLUMNS)
      .eq("author_id", userId)
      .order("created_at", { ascending: false })
      .limit(EARNINGS_ITEMS_LIMIT)
  ]);
  if (stats.error || bonuses.error) {
    console.error("Failed to load earnings", stats.error ?? bonuses.error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load earnings");
  }
  return c.json(
    mapEarnings(((stats.data ?? []) as AuthorStatsRow[])[0], (bonuses.data ?? []) as unknown as BonusRow[])
  );
});

users.get("/users/me/company", async (c) => {
  const { data, error } = await adminClient(c.env)
    .from("company_profiles")
    .select(COMPANY_PROFILE_COLUMNS)
    .eq("user_id", c.get("user").id)
    .maybeSingle();
  if (error) {
    console.error("Failed to load company profile", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load company profile");
  }
  if (!data) throw new AppError(404, "NOT_FOUND", "Company profile not found");
  return c.json(mapCompanyProfile(data as unknown as CompanyProfileRow));
});

users.put("/users/me/company", async (c) => {
  const input = await parseJson(c, companyInputSchema);
  const userId = c.get("user").id;

  const { data, error } = await adminClient(c.env)
    .from("company_profiles")
    .upsert(companyUpsertRow(userId, input), { onConflict: "user_id" })
    .select(COMPANY_PROFILE_COLUMNS)
    .single();
  if (error || !data) {
    console.error("Failed to save company profile", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to save company profile");
  }
  return c.json(mapCompanyProfile(data as unknown as CompanyProfileRow));
});

// FR-09: акаунт блокується, профіль знеособлюється (SQL delete_user_account),
// замовлення й платежі лишаються для бухгалтерії. Після цього вхід у наш API
// неможливий (loadUserProfile відхиляє статус deleted).
users.delete("/users/me", async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);

  const { error } = await admin.rpc("delete_user_account", { p_user_id: user.id });
  if (error) {
    if (isLastAdminError(error)) {
      throw new AppError(409, "CONFLICT", "The last active administrator cannot delete the account");
    }
    console.error("Failed to delete account", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to delete account");
  }

  await writeAudit(admin, {
    actorId: user.id,
    action: "user.delete_account",
    entityType: "user",
    entityId: user.id,
    before: { status: user.status },
    after: { status: "deleted" }
  });

  // Supabase Auth тримає власну копію email: прибираємо її й забороняємо вхід.
  // Якщо виклик не вдався, акаунт у нашому API вже закритий, а залишок у Auth
  // лише логуємо для ручного донесення.
  const { error: authError } = await admin.auth.admin.updateUserById(user.id, {
    email: deletedAuthEmail(user.id),
    email_confirm: true,
    ban_duration: AUTH_BAN_DURATION
  });
  if (authError) {
    console.error("Failed to scrub Supabase Auth user after account deletion", { userId: user.id, authError });
  }

  clearRefreshCookie(c);
  return c.body(null, 202);
});

users.get("/notifications", async (c) => {
  const parsed = notificationQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid notification query");
  }
  const { page, limit, unreadOnly } = parsed.data;
  const user = c.get("user");
  const from = (page - 1) * limit;

  let query = adminClient(c.env)
    .from("notifications")
    .select("id,type,title,body,data,read_at,created_at", { count: "exact" })
    .eq("user_id", user.id);
  if (unreadOnly) query = query.is("read_at", null);

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list notifications", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list notifications");
  }

  const total = count ?? 0;
  return c.json({
    items: ((data ?? []) as unknown as NotificationRow[]).map(mapNotification),
    page,
    limit,
    total,
    hasMore: from + (data ?? []).length < total
  });
});

users.patch("/notifications/:notificationId", async (c) => {
  await parseJson(c, readSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", c.req.param("notificationId"))
    .eq("user_id", user.id)
    .select("id,type,title,body,data,read_at,created_at")
    .maybeSingle();

  if (error) {
    console.error("Failed to mark notification read", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update notification");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Сповіщення не знайдено");
  }

  return c.json(mapNotification(data as unknown as NotificationRow));
});

users.post("/notifications/read-all", async (c) => {
  const user = c.get("user");
  const { error } = await adminClient(c.env)
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .is("read_at", null);

  if (error) {
    console.error("Failed to mark notifications read", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update notifications");
  }

  return c.body(null, 204);
});
