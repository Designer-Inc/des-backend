import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import {
  bonusListQuery,
  mapBonus,
  type BonusAuthor,
  type BonusContext,
  type BonusDesign,
  type BonusOrder,
  type BonusOrderItem,
  type BonusRow
} from "../lib/admin-bonuses";
import { writeAudit } from "../lib/audit";
import { AppError } from "../lib/errors";
import { adminClient } from "../lib/supabase";
import { requireAuth, requireRole } from "../middleware/auth";

const BONUS_COLUMNS =
  "id,order_item_id,author_id,design_id,amount_minor,percent,status,created_at,paid_at";

function parseId(value: string | undefined): string {
  const parsed = value ? /^[0-9a-f-]{36}$/i.test(value) : false;
  if (!parsed) throw new AppError(404, "NOT_FOUND", "Винагороду не знайдено");
  return value!;
}

async function loadContext(
  admin: SupabaseClient,
  rows: BonusRow[]
): Promise<BonusContext> {
  const authorIds = [...new Set(rows.map((row) => row.author_id))];
  const designIds = [...new Set(rows.map((row) => row.design_id))];
  const itemIds = [...new Set(rows.map((row) => row.order_item_id))];

  const [authors, designs, items] = await Promise.all([
    authorIds.length
      ? admin.from("users").select("id,full_name,email").in("id", authorIds)
      : Promise.resolve({ data: [], error: null }),
    designIds.length
      ? admin.from("designs").select("id,title").in("id", designIds)
      : Promise.resolve({ data: [], error: null }),
    itemIds.length
      ? admin.from("order_items").select("id,order_id").in("id", itemIds)
      : Promise.resolve({ data: [], error: null })
  ]);

  if (authors.error || designs.error || items.error) {
    console.error("Failed to load bonus context", authors.error ?? designs.error ?? items.error);
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося завантажити винагороди");
  }

  const itemRows = (items.data ?? []) as unknown as BonusOrderItem[];
  const orderIds = [...new Set(itemRows.map((row) => row.order_id))];
  const orders = orderIds.length
    ? await admin.from("orders").select("id,order_number").in("id", orderIds)
    : { data: [], error: null };
  if (orders.error) {
    console.error("Failed to load bonus orders", orders.error);
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося завантажити винагороди");
  }

  return {
    authors: new Map(
      ((authors.data ?? []) as unknown as BonusAuthor[]).map((row) => [row.id, row])
    ),
    designs: new Map(
      ((designs.data ?? []) as unknown as BonusDesign[]).map((row) => [row.id, row])
    ),
    orderItems: new Map(itemRows.map((row) => [row.id, row])),
    orders: new Map(
      ((orders.data ?? []) as unknown as BonusOrder[]).map((row) => [row.id, row])
    )
  };
}

export const adminBonuses = new Hono<AppEnv>();

adminBonuses.use(
  "/admin/author-bonuses",
  requireAuth,
  requireRole("admin", "super_admin")
);
adminBonuses.use(
  "/admin/author-bonuses/*",
  requireAuth,
  requireRole("admin", "super_admin")
);

adminBonuses.get("/admin/author-bonuses", async (c) => {
  const parsed = bonusListQuery.safeParse(c.req.query());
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
  const { status, page, limit } = parsed.data;
  const offset = (page - 1) * limit;
  const admin = adminClient(c.env);

  let query = admin.from("author_bonuses").select(BONUS_COLUMNS, { count: "exact" });
  if (status) query = query.eq("status", status);

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) {
    console.error("Failed to load author bonuses", error);
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося завантажити винагороди");
  }

  const rows = (data ?? []) as unknown as BonusRow[];
  const context = await loadContext(admin, rows);

  return c.json({
    items: rows.map((row) => mapBonus(row, context)),
    page,
    limit,
    total: count ?? 0,
    hasMore: offset + limit < (count ?? 0)
  });
});

adminBonuses.post("/admin/author-bonuses/:bonusId/mark-paid", async (c) => {
  const bonusId = parseId(c.req.param("bonusId"));
  const admin = adminClient(c.env);
  const actor = c.get("user");

  const { data, error } = await admin
    .from("author_bonuses")
    .select(BONUS_COLUMNS)
    .eq("id", bonusId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load author bonus", error);
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося завантажити винагороду");
  }
  const bonus = data as unknown as BonusRow | null;
  if (!bonus) throw new AppError(404, "NOT_FOUND", "Винагороду не знайдено");
  if (bonus.status !== "accrued") {
    throw new AppError(409, "CONFLICT", "Винагорода вже виплачена або скасована");
  }

  const paidAt = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("author_bonuses")
    .update({ status: "paid", paid_at: paidAt })
    .eq("id", bonus.id)
    .eq("status", "accrued")
    .select(BONUS_COLUMNS)
    .maybeSingle();
  if (updateError) {
    console.error("Failed to mark author bonus paid", updateError);
    throw new AppError(500, "INTERNAL_ERROR", "Не вдалося оновити винагороду");
  }
  if (!updated) {
    throw new AppError(409, "CONFLICT", "Винагорода вже виплачена або скасована");
  }

  await writeAudit(admin, {
    actorId: actor.id,
    action: "author_bonus.mark_paid",
    entityType: "author_bonus",
    entityId: bonus.id,
    before: { status: bonus.status },
    after: { status: "paid", paidAt }
  });

  // notification_type не має окремого значення для винагороди: це грошова подія.
  const { error: notifyError } = await admin.from("notifications").insert({
    user_id: bonus.author_id,
    type: "payment",
    title: "Винагороду виплачено",
    body: `Винагороду за дизайн нараховано й позначено як виплачену`,
    data: { bonusId: bonus.id }
  });
  if (notifyError) console.error("Failed to notify author about bonus payout", notifyError);

  const context = await loadContext(admin, [updated as unknown as BonusRow]);
  return c.json(mapBonus(updated as unknown as BonusRow, context));
});
