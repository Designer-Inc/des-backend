import { Hono, type Context } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { validateCanvas, type CanvasInput } from "../lib/design-canvas";
import { AppError } from "../lib/errors";
import { getBearerToken } from "../lib/bearer";
import { adminClient, anonClient } from "../lib/supabase";
import { loadUserProfile } from "../lib/user";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const canvasSchema = z
  .object({
    version: z.string(),
    unit: z.string(),
    printAreaId: z.guid(),
    widthMm: z.number(),
    heightMm: z.number(),
    pxPerMm: z.number(),
    objects: z.array(z.record(z.string(), z.unknown())).max(20)
  })
  .passthrough();

const createSchema = z.object({
  baseProductId: z.guid(),
  printAreaId: z.guid(),
  title: z.string().trim().min(3).max(60).nullish(),
  description: z.string().max(300).nullish(),
  tags: z.array(z.string().max(30)).max(10).optional(),
  canvas: canvasSchema,
  previewFileId: z.guid().nullish()
});

const updateSchema = z.object({
  title: z.string().trim().min(3).max(60).nullish(),
  description: z.string().max(300).nullish(),
  tags: z.array(z.string().max(30)).max(10).optional(),
  canvas: canvasSchema.optional(),
  previewFileId: z.guid().nullish()
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  productId: z.guid().optional(),
  authorId: z.guid().optional(),
  sort: z.enum(["newest", "popular"]).default("newest")
});

const mineQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(["draft", "pending_moderation", "published", "rejected", "hidden", "archived"])
    .optional()
});

interface DesignRow {
  id: string;
  author_id: string;
  base_product_id: string;
  print_area_id: string;
  title: string | null;
  description: string | null;
  tags: string[];
  canvas: CanvasInput;
  status: string;
  current_version_id: string | null;
  preview_file_id: string | null;
  author_bonus_percent: number | string;
  rejection_reason: string | null;
  hidden_reason: string | null;
  rights_confirmed_at: string | null;
  rights_document_version: string | null;
  forked_from_id: string | null;
  view_count: number;
  order_count: number;
  copies_count: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PrintAreaRow {
  id: string;
  width_mm: number | string;
  height_mm: number | string;
}

async function optionalUserId(c: Context<AppEnv>): Promise<string | null> {
  const token = getBearerToken(c);
  if (!token) return null;
  const { data, error } = await anonClient(c.env).auth.getUser(token);
  if (error || !data.user) return null;
  return data.user.id;
}

async function validateDesignInput(
  admin: SupabaseClient,
  userId: string,
  baseProductId: string,
  printAreaId: string,
  canvas: CanvasInput
): Promise<void> {
  const { data: productData, error: productError } = await admin
    .from("products")
    .select("id,is_active,is_customizable")
    .eq("id", baseProductId)
    .maybeSingle();
  if (productError) {
    console.error("Failed to load design product", productError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to validate design");
  }
  const product = productData as unknown as {
    is_active: boolean;
    is_customizable: boolean;
  } | null;
  if (!product || !product.is_active || !product.is_customizable) {
    throw new AppError(422, "VALIDATION_ERROR", "Товар не можна кастомізувати");
  }

  const { data: areaData, error: areaError } = await admin
    .from("print_areas")
    .select("id,width_mm,height_mm")
    .eq("id", printAreaId)
    .eq("product_id", baseProductId)
    .maybeSingle();
  if (areaError) {
    console.error("Failed to load print area", areaError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to validate design");
  }
  const area = areaData as unknown as PrintAreaRow | null;
  if (!area) {
    throw new AppError(422, "VALIDATION_ERROR", "Зону друку не знайдено для цього товару");
  }

  const errors = validateCanvas(canvas, {
    id: area.id,
    widthMm: Number(area.width_mm),
    heightMm: Number(area.height_mm)
  });
  if (errors.length > 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Макет не пройшов перевірку", [
      { field: "canvas", message: errors.join("; ") }
    ]);
  }

  const fileIds = [
    ...new Set(
      (canvas.objects ?? [])
        .map((object) => object.fileId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (fileIds.length > 0) {
    const { data: files, error: filesError } = await admin
      .from("files")
      .select("id,owner_id,status")
      .in("id", fileIds);
    if (filesError) {
      console.error("Failed to validate design files", filesError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to validate design");
    }
    const rows = (files ?? []) as unknown as Array<{
      id: string;
      owner_id: string | null;
      status: string;
    }>;
    const valid = new Set(
      rows.filter((file) => file.owner_id === userId && file.status === "ready").map((file) => file.id)
    );
    if (fileIds.some((id) => !valid.has(id))) {
      throw new AppError(422, "VALIDATION_ERROR", "Файли макета недоступні");
    }
  }
}

async function mapDesigns(
  admin: SupabaseClient,
  rows: DesignRow[]
) {
  if (rows.length === 0) return [];

  const productIds = [...new Set(rows.map((row) => row.base_product_id))];
  const authorIds = [...new Set(rows.map((row) => row.author_id))];
  const [{ data: products }, { data: authors }] = await Promise.all([
    admin
      .from("products")
      .select("id,name,slug,base_price_minor,currency,is_active")
      .in("id", productIds),
    admin.from("users").select("id,full_name").in("id", authorIds)
  ]);

  const productMap = new Map(
    ((products ?? []) as Array<{
      id: string;
      name: string;
      slug: string;
      base_price_minor: number;
      currency: string;
      is_active: boolean;
    }>).map((product) => [product.id, product])
  );
  const authorMap = new Map(
    ((authors ?? []) as Array<{ id: string; full_name: string }>).map((author) => [
      author.id,
      author.full_name
    ])
  );

  return rows.map((row) => {
    const product = productMap.get(row.base_product_id);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      tags: row.tags,
      status: row.status,
      previewUrl: null,
      baseProduct: product
        ? {
            id: product.id,
            name: product.name,
            slug: product.slug,
            basePriceMinor: product.base_price_minor,
            currency: product.currency,
            isActive: product.is_active
          }
        : null,
      printAreaId: row.print_area_id,
      author: {
        id: row.author_id,
        fullName: authorMap.get(row.author_id) ?? "",
        avatarUrl: null
      },
      viewCount: Number(row.view_count),
      orderCount: Number(row.order_count),
      copiesCount: Number(row.copies_count),
      publishedAt: row.published_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      authorBonusPercent: Number(row.author_bonus_percent),
      currentVersionId: row.current_version_id,
      canvas: row.canvas,
      rejectionReason: row.rejection_reason,
      hiddenReason: row.hidden_reason,
      rightsConfirmedAt: row.rights_confirmed_at,
      rightsDocumentVersion: row.rights_document_version,
      forkedFromId: row.forked_from_id,
      files: []
    };
  });
}

export const designs = new Hono<AppEnv>();

designs.get("/designs", async (c) => {
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid design query");
  }
  const { page, limit, q, productId, authorId, sort } = parsed.data;
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin
    .from("designs")
    .select("*", { count: "exact" })
    .eq("status", "published")
    .is("deleted_at", null);
  if (q) query = query.ilike("title", `%${q.replace(/[\\%_]/g, "\\$&")}%`);
  if (productId) query = query.eq("base_product_id", productId);
  if (authorId) query = query.eq("author_id", authorId);

  const { data, error, count } = await query
    .order(sort === "popular" ? "order_count" : "published_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list designs", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list designs");
  }

  const total = count ?? 0;
  return c.json({
    items: await mapDesigns(admin, (data ?? []) as unknown as DesignRow[]),
    page,
    limit,
    total,
    hasMore: from + (data ?? []).length < total
  });
});

designs.get("/designs/mine", requireAuth, async (c) => {
  const parsed = mineQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid design query");
  }
  const { page, limit, status } = parsed.data;
  const user = c.get("user");
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin
    .from("designs")
    .select("*", { count: "exact" })
    .eq("author_id", user.id)
    .is("deleted_at", null);
  if (status) query = query.eq("status", status);

  const { data, error, count } = await query
    .order("updated_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list my designs", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list designs");
  }

  const total = count ?? 0;
  return c.json({
    items: await mapDesigns(admin, (data ?? []) as unknown as DesignRow[]),
    page,
    limit,
    total,
    hasMore: from + (data ?? []).length < total
  });
});

designs.post("/designs", requireAuth, async (c) => {
  const body = await parseJson(c, createSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  await validateDesignInput(
    admin,
    user.id,
    body.baseProductId,
    body.printAreaId,
    body.canvas as CanvasInput
  );

  const { data, error } = await admin
    .from("designs")
    .insert({
      author_id: user.id,
      base_product_id: body.baseProductId,
      print_area_id: body.printAreaId,
      title: body.title ?? null,
      description: body.description ?? null,
      tags: body.tags ?? [],
      canvas: body.canvas,
      status: "draft"
    })
    .select("*")
    .single();

  if (error || !data) {
    console.error("Failed to create design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create design");
  }

  const design = data as unknown as DesignRow;
  const fileIds = [
    ...new Set(
      ((body.canvas.objects ?? []) as Array<{ fileId?: string }>)
        .map((object) => object.fileId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (fileIds.length > 0) {
    await admin.from("design_files").insert(
      fileIds.map((fileId) => ({
        design_id: design.id,
        file_id: fileId,
        role: "artwork"
      }))
    );
  }

  const mapped = await mapDesigns(admin, [design]);
  return c.json(mapped[0], 201);
});

designs.get("/designs/:designId", async (c) => {
  const admin = adminClient(c.env);
  const { data, error } = await admin
    .from("designs")
    .select("*")
    .eq("id", c.req.param("designId"))
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    console.error("Failed to load design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load design");
  }
  if (!data) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }

  const design = data as unknown as DesignRow;
  if (design.status !== "published") {
    const userId = await optionalUserId(c);
    if (!userId) {
      throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
    }
    if (userId !== design.author_id) {
      const user = await loadUserProfile(admin, userId);
      if (!["moderator", "admin", "super_admin"].includes(user.role)) {
        throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
      }
    }
  }

  const mapped = await mapDesigns(admin, [design]);
  return c.json(mapped[0]);
});

designs.patch("/designs/:designId", requireAuth, async (c) => {
  const body = await parseJson(c, updateSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("designs")
    .select("*")
    .eq("id", c.req.param("designId"))
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    console.error("Failed to load design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update design");
  }
  const design = data as unknown as DesignRow | null;
  if (!design || design.author_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  if (!["draft", "rejected"].includes(design.status)) {
    throw new AppError(409, "CONFLICT", "Редагувати можна лише чернетку");
  }

  if (body.canvas) {
    await validateDesignInput(
      admin,
      user.id,
      design.base_product_id,
      design.print_area_id,
      body.canvas as CanvasInput
    );
  }

  const patch: Record<string, unknown> = {};
  if (body.title !== undefined) patch.title = body.title;
  if (body.description !== undefined) patch.description = body.description;
  if (body.tags !== undefined) patch.tags = body.tags;
  if (body.canvas !== undefined) patch.canvas = body.canvas;

  const { data: updated, error: updateError } = await admin
    .from("designs")
    .update(patch)
    .eq("id", design.id)
    .select("*")
    .single();

  if (updateError || !updated) {
    console.error("Failed to update design", updateError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to update design");
  }

  const mapped = await mapDesigns(admin, [updated as unknown as DesignRow]);
  return c.json(mapped[0]);
});

designs.delete("/designs/:designId", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("designs")
    .select("id,author_id,status")
    .eq("id", c.req.param("designId"))
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    console.error("Failed to load design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to delete design");
  }
  const design = data as unknown as {
    id: string;
    author_id: string;
    status: string;
  } | null;
  if (!design || design.author_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  if (!["draft", "rejected"].includes(design.status)) {
    throw new AppError(409, "CONFLICT", "Видалити можна лише чернетку");
  }

  const { error: deleteError } = await admin
    .from("designs")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", design.id);
  if (deleteError) {
    console.error("Failed to delete design", deleteError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to delete design");
  }

  return c.body(null, 204);
});
