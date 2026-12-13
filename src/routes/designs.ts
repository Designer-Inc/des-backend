import { Hono, type Context } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { validateCanvas, type CanvasInput } from "../lib/design-canvas";
import { lockCanvasFiles, syncCanvasFiles } from "../lib/file-locks";
import {
  assertPublishable,
  forkedTitle,
  isForkable,
  nextVersionNumber,
  staffRole
} from "../lib/design-lifecycle";
import { AppError } from "../lib/errors";
import { mapReport, type ReportRow } from "../lib/report";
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

const publishSchema = z.object({
  rightsConfirmed: z.literal(true),
  rightsDocumentVersion: z.string().trim().min(1).max(50)
});

const reportSchema = z.object({
  reason: z.enum(["copyright", "offensive", "illegal", "spam", "other"]),
  details: z.string().trim().max(1000).optional()
});

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

const mineQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(["draft", "pending_moderation", "published", "rejected", "hidden", "archived"])
    .optional()
});

export interface DesignRow {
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
  canvas: CanvasInput,
  inheritedFileIds: ReadonlySet<string> = new Set()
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
      rows
        .filter(
          (file) =>
            file.status === "ready" &&
            (file.owner_id === userId || inheritedFileIds.has(file.id))
        )
        .map((file) => file.id)
    );
    if (fileIds.some((id) => !valid.has(id))) {
      throw new AppError(422, "VALIDATION_ERROR", "Файли макета недоступні");
    }
  }
}

export interface DesignViewer {
  id: string;
  role: string;
}

export async function mapDesigns(
  admin: SupabaseClient,
  rows: DesignRow[],
  viewer: DesignViewer | null = null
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
    const privileged =
      viewer !== null && (viewer.id === row.author_id || staffRole(viewer.role));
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
      // OpenAPI: бонус і версія прав видимі лише власнику та персоналу.
      ...(privileged
        ? {
            authorBonusPercent: Number(row.author_bonus_percent),
            rightsConfirmedAt: row.rights_confirmed_at,
            rightsDocumentVersion: row.rights_document_version
          }
        : {}),
      currentVersionId: row.current_version_id,
      canvas: row.canvas,
      rejectionReason: row.rejection_reason,
      hiddenReason: row.hidden_reason,
      forkedFromId: row.forked_from_id,
      files: []
    };
  });
}

/**
 * Копія опублікованого дизайну посилається на файли першого автора. Такі файли
 * вже пройшли модерацію разом з оригіналом, тому дозволяємо їх у макеті копії.
 */
async function inheritedFileIds(
  admin: SupabaseClient,
  design: Pick<DesignRow, "forked_from_id">
): Promise<Set<string>> {
  if (!design.forked_from_id) return new Set();
  const { data, error } = await admin
    .from("design_files")
    .select("file_id")
    .eq("design_id", design.forked_from_id);
  if (error) {
    console.error("Failed to load inherited design files", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to validate design");
  }
  return new Set(((data ?? []) as Array<{ file_id: string }>).map((row) => row.file_id));
}

async function loadDesign(admin: SupabaseClient, designId: string): Promise<DesignRow | null> {
  const { data, error } = await admin
    .from("designs")
    .select("*")
    .eq("id", designId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    console.error("Failed to load design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load design");
  }
  return (data as unknown as DesignRow | null) ?? null;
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
    items: await mapDesigns(admin, (data ?? []) as unknown as DesignRow[], user),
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

  const mapped = await mapDesigns(admin, [design], user);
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
  const viewerId = await optionalUserId(c);
  const viewer = viewerId ? await loadUserProfile(admin, viewerId) : null;

  const isPublicView =
    design.status === "published" &&
    viewerId !== design.author_id &&
    !(viewer && staffRole(viewer.role));

  if (design.status !== "published") {
    if (!viewerId) {
      throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
    }
    if (viewerId !== design.author_id && !(viewer && staffRole(viewer.role))) {
      throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
    }
  } else if (isPublicView) {
    // FR-04: публічний перегляд рахується, власник і персонал свої перегляди не додають.
    const { error: viewError } = await admin.rpc("increment_design_view_count", {
      p_design_id: design.id
    });
    if (viewError) console.error("Failed to increment design view count", viewError);
  }

  // Приватні відповіді не можна віддавати спільним кешам (PRODUCT_SPEC 7.7).
  if (!isPublicView) c.header("Cache-Control", "private, no-store");

  const mapped = await mapDesigns(admin, [design], viewer);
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
      body.canvas as CanvasInput,
      await inheritedFileIds(admin, design)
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

  if (body.canvas) {
    await syncCanvasFiles(admin, design.id, body.canvas as { objects?: Array<{ fileId?: string }> });
  }

  const mapped = await mapDesigns(admin, [updated as unknown as DesignRow], user);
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

designs.post("/designs/:designId/publish", requireAuth, async (c) => {
  const body = await parseJson(c, publishSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const design = await loadDesign(admin, c.req.param("designId"));
  if (!design || design.author_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  assertPublishable({
    status: design.status,
    title: design.title,
    canvas: design.canvas
  });

  // Сервер заново перевіряє межі зони друку та файли (FR-14), а не довіряє чернетці.
  await validateDesignInput(
    admin,
    user.id,
    design.base_product_id,
    design.print_area_id,
    design.canvas,
    await inheritedFileIds(admin, design)
  );

  const { data: versionRows, error: versionsError } = await admin
    .from("design_versions")
    .select("version_number")
    .eq("design_id", design.id);
  if (versionsError) {
    console.error("Failed to load design versions", versionsError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to publish design");
  }
  const versionNumber = nextVersionNumber(
    ((versionRows ?? []) as Array<{ version_number: number }>).map((row) => row.version_number)
  );

  const confirmedAt = new Date().toISOString();
  const { data: version, error: insertError } = await admin
    .from("design_versions")
    .insert({
      design_id: design.id,
      version_number: versionNumber,
      source: "author",
      status: "pending_moderation",
      canvas: design.canvas,
      base_product_id: design.base_product_id,
      print_area_id: design.print_area_id,
      rights_confirmed_at: confirmedAt,
      rights_document_version: body.rightsDocumentVersion,
      author_bonus_percent: design.author_bonus_percent,
      created_by: user.id
    })
    .select("id")
    .single();
  if (insertError || !version) {
    console.error("Failed to create design version", insertError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to publish design");
  }
  const versionId = (version as unknown as { id: string }).id;
  await lockCanvasFiles(admin, design.canvas);

  // Умовне оновлення: якщо статус змінився між перевіркою й записом, відкочуємо версію.
  const { data: updated, error: updateError } = await admin
    .from("designs")
    .update({
      status: "pending_moderation",
      rights_confirmed_at: confirmedAt,
      rights_document_version: body.rightsDocumentVersion,
      rejection_reason: null
    })
    .eq("id", design.id)
    .in("status", ["draft", "rejected"])
    .select("*");
  const updatedRows = (updated ?? []) as unknown as DesignRow[];
  if (updateError || updatedRows.length === 0) {
    await admin.from("design_versions").delete().eq("id", versionId);
    if (updateError) {
      console.error("Failed to submit design", updateError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to publish design");
    }
    throw new AppError(409, "CONFLICT", "Статус дизайну змінився, спробуйте ще раз");
  }

  const { error: consentError } = await admin.from("legal_acceptances").insert({
    user_id: user.id,
    consent_type: "design_rights",
    document_version: body.rightsDocumentVersion,
    context_type: "design_publish",
    context_id: design.id
  });
  if (consentError) {
    console.error("Failed to store design rights consent", consentError);
  }

  const mapped = await mapDesigns(admin, [updatedRows[0]], user);
  return c.json(mapped[0]);
});

designs.post("/designs/:designId/fork", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);

  const source = await loadDesign(admin, c.req.param("designId"));
  if (!source) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  if (!isForkable(source.status)) {
    // Чужі неопубліковані дизайни для користувача не існують, власні й службові бачимо.
    if (source.author_id !== user.id && !staffRole(user.role)) {
      throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
    }
    throw new AppError(403, "FORBIDDEN", "Взяти за основу можна лише опублікований дизайн");
  }

  const { data: created, error } = await admin
    .from("designs")
    .insert({
      author_id: user.id,
      base_product_id: source.base_product_id,
      print_area_id: source.print_area_id,
      forked_from_id: source.id,
      title: forkedTitle(source.title),
      description: source.description,
      tags: source.tags,
      canvas: source.canvas,
      status: "draft"
    })
    .select("*")
    .single();
  if (error || !created) {
    console.error("Failed to fork design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to fork design");
  }
  const copy = created as unknown as DesignRow;

  // Копіюємо прив'язки файлів, щоб макет копії лишався валідним (див. inheritedFileIds).
  const { data: sourceFiles } = await admin
    .from("design_files")
    .select("file_id,role")
    .eq("design_id", source.id)
    .eq("role", "artwork");
  const artwork = (sourceFiles ?? []) as unknown as Array<{ file_id: string; role: string }>;
  if (artwork.length > 0) {
    await admin.from("design_files").insert(
      artwork.map((file) => ({ design_id: copy.id, file_id: file.file_id, role: file.role }))
    );
  }

  const { error: counterError } = await admin.rpc("increment_design_copies_count", {
    p_design_id: source.id
  });
  if (counterError) {
    console.error("Failed to increment design copies count", counterError);
  }

  const mapped = await mapDesigns(admin, [copy], user);
  return c.json(mapped[0], 201);
});

async function loadDesignForOwnerOrStaff(
  c: Context<AppEnv>,
  admin: SupabaseClient
): Promise<DesignRow> {
  const design = await loadDesign(admin, c.req.param("designId") ?? "");
  if (!design) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }
  const user = c.get("user");
  if (design.author_id !== user.id && !staffRole(user.role)) {
    throw new AppError(403, "FORBIDDEN", "Недостатньо прав для цього дизайну");
  }
  return design;
}

designs.get("/designs/:designId/versions", requireAuth, async (c) => {
  const parsed = pageQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid pagination query");
  }
  const { page, limit } = parsed.data;
  const admin = adminClient(c.env);
  const design = await loadDesignForOwnerOrStaff(c, admin);
  const from = (page - 1) * limit;

  const { data, error, count } = await admin
    .from("design_versions")
    .select("*", { count: "exact" })
    .eq("design_id", design.id)
    .order("version_number", { ascending: false })
    .range(from, from + limit - 1);
  if (error) {
    console.error("Failed to list design versions", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list design versions");
  }

  const rows = (data ?? []) as unknown as Array<{
    id: string;
    design_id: string;
    version_number: number;
    source: string;
    status: string;
    base_product_id: string;
    print_area_id: string;
    author_bonus_percent: number | string;
    canvas: CanvasInput;
    rights_confirmed_at: string | null;
    rights_document_version: string | null;
    rejection_reason: string | null;
    published_at: string | null;
    created_at: string;
  }>;
  const total = count ?? 0;

  return c.json({
    items: rows.map((row) => ({
      id: row.id,
      designId: row.design_id,
      versionNumber: row.version_number,
      source: row.source,
      status: row.status,
      baseProductId: row.base_product_id,
      printAreaId: row.print_area_id,
      authorBonusPercent: Number(row.author_bonus_percent),
      previewUrl: null,
      canvas: row.canvas,
      rightsConfirmedAt: row.rights_confirmed_at,
      rightsDocumentVersion: row.rights_document_version,
      rejectionReason: row.rejection_reason,
      publishedAt: row.published_at,
      createdAt: row.created_at
    })),
    page,
    limit,
    total,
    hasMore: from + rows.length < total
  });
});

designs.get("/designs/:designId/stats", requireAuth, async (c) => {
  const admin = adminClient(c.env);
  const design = await loadDesignForOwnerOrStaff(c, admin);

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [bonuses, recent] = await Promise.all([
    admin.from("author_bonuses").select("amount_minor,status").eq("design_id", design.id),
    admin
      .from("order_items")
      .select("id", { count: "exact", head: true })
      .eq("design_id", design.id)
      .gte("created_at", since)
  ]);
  if (bonuses.error || recent.error) {
    console.error("Failed to load design stats", bonuses.error ?? recent.error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load design stats");
  }

  const rows = (bonuses.data ?? []) as unknown as Array<{ amount_minor: number; status: string }>;
  const sum = (status: string) =>
    rows.filter((row) => row.status === status).reduce((total, row) => total + row.amount_minor, 0);

  return c.json({
    designId: design.id,
    views: Number(design.view_count),
    orders: Number(design.order_count),
    copies: Number(design.copies_count),
    bonusAccruedMinor: sum("accrued"),
    bonusPaidMinor: sum("paid"),
    last30DaysOrders: recent.count ?? 0
  });
});

designs.post("/designs/:designId/reports", requireAuth, async (c) => {
  const body = await parseJson(c, reportSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const design = await loadDesign(admin, c.req.param("designId") ?? "");
  // Скаржитися можна лише на опублікований дизайн: інших статусів публіка не бачить.
  if (!design || design.status !== "published") {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }

  const { count, error: duplicateError } = await admin
    .from("design_reports")
    .select("id", { count: "exact", head: true })
    .eq("design_id", design.id)
    .eq("reporter_id", user.id)
    .in("status", ["open", "reviewing"]);
  if (duplicateError) {
    console.error("Failed to check duplicate report", duplicateError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create report");
  }
  if ((count ?? 0) > 0) {
    throw new AppError(409, "CONFLICT", "Ви вже подали скаргу на цей дизайн");
  }

  const { data, error } = await admin
    .from("design_reports")
    .insert({
      design_id: design.id,
      reporter_id: user.id,
      reason: body.reason,
      details: body.details ?? null
    })
    .select("*")
    .single();
  if (error || !data) {
    console.error("Failed to create design report", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create report");
  }

  return c.json(
    mapReport(data as unknown as ReportRow, {
      designTitle: design.title,
      reporterName: user.fullName
    }),
    201
  );
});
