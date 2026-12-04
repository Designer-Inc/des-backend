import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { AppError } from "../lib/errors";
import { adminClient } from "../lib/supabase";
import { loadUserProfile } from "../lib/user";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(30).nullish(),
  locale: z.enum(["uk", "en"]).optional()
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
