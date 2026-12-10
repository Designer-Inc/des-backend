// Адмінка каталогу (FR-40): категорії, товари з варіантами / зонами друку /
// фото / знижками, залишки й ціни варіантів. Доступ: admin, super_admin.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { writeAudit } from "../lib/audit";
import {
  buildProductPayload,
  categoryCreateSchema,
  categoryInsertRow,
  categoryPatchSchema,
  categoryUpdateRow,
  mapCatalogDbError,
  productAggregateSchema,
  variantPatchSchema,
  variantUpdateRow
} from "../lib/catalog-admin";
import { AppError } from "../lib/errors";
import { fileUrl } from "../lib/file-url";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth, requireRole } from "../middleware/auth";
import {
  mapCategory,
  mapProductDetail,
  mapProductSummary,
  productDetailSelect,
  productQueryFilter,
  productSummarySelect,
  type CategoryRow,
  type ProductDetailRow,
  type ProductRow
} from "./catalog";

export const adminCatalog = new Hono<AppEnv>();

const guard = [requireAuth, requireRole("admin", "super_admin")] as const;
adminCatalog.use("/admin/categories", ...guard);
adminCatalog.use("/admin/categories/*", ...guard);
adminCatalog.use("/admin/products", ...guard);
adminCatalog.use("/admin/products/*", ...guard);
adminCatalog.use("/admin/variants/*", ...guard);

const CATEGORY_COLUMNS = "id,name,slug,description,position,is_active";

const booleanQuery = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .default(true);

const categoryListQuery = z.object({ includeInactive: booleanQuery });

const productListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  includeInactive: booleanQuery
});

function parseId(raw: string, what: string): string {
  const id = z.guid().safeParse(raw);
  if (!id.success) throw new AppError(404, "NOT_FOUND", `${what} not found`);
  return id.data;
}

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

function dbFailure(message: string, error: { code?: string; message?: string; details?: string }): AppError {
  const mapped = mapCatalogDbError(error);
  if (mapped) return mapped;
  console.error(message, error);
  return new AppError(500, "INTERNAL_ERROR", message);
}

async function loadCategory(admin: ReturnType<typeof adminClient>, id: string): Promise<CategoryRow> {
  const { data, error } = await admin.from("categories").select(CATEGORY_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw dbFailure("Failed to load category", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Category not found");
  return data as CategoryRow;
}

async function loadAdminProduct(admin: ReturnType<typeof adminClient>, id: string) {
  const { data, error } = await admin.from("products").select(productDetailSelect).eq("id", id).maybeSingle();
  if (error) throw dbFailure("Failed to load product", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Product not found");
  return mapProductDetail(data as unknown as ProductDetailRow, { includeInactive: true });
}

/** Категорію з активними товарами деактивувати не можна: вони зникли б із каталогу разом із нею. */
async function assertNoActiveProducts(admin: ReturnType<typeof adminClient>, categoryId: string) {
  const { count, error } = await admin
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("category_id", categoryId)
    .eq("is_active", true);
  if (error) throw dbFailure("Failed to check category products", error);
  if ((count ?? 0) > 0) {
    throw new AppError(409, "CONFLICT", "Category has active products: deactivate or move them first");
  }
}

// --- Категорії ---------------------------------------------------------------

adminCatalog.get("/admin/categories", async (c) => {
  const { includeInactive } = parseQuery(categoryListQuery, c.req.query());
  let query = adminClient(c.env).from("categories").select(CATEGORY_COLUMNS);
  if (!includeInactive) query = query.eq("is_active", true);
  const { data, error } = await query
    .order("position", { ascending: true })
    .order("name", { ascending: true });
  if (error) throw dbFailure("Failed to load categories", error);
  return c.json({ items: ((data ?? []) as CategoryRow[]).map(mapCategory) });
});

adminCatalog.post("/admin/categories", async (c) => {
  const row = categoryInsertRow(await parseJson(c, categoryCreateSchema));
  const admin = adminClient(c.env);

  const { data, error } = await admin.from("categories").insert(row).select(CATEGORY_COLUMNS).single();
  if (error || !data) throw dbFailure("Failed to create category", error ?? {});

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "category.create",
    entityType: "category",
    entityId: (data as CategoryRow).id,
    after: data
  });
  return c.json(mapCategory(data as CategoryRow), 201);
});

adminCatalog.patch("/admin/categories/:categoryId", async (c) => {
  const id = parseId(c.req.param("categoryId"), "Category");
  const patch = await parseJson(c, categoryPatchSchema);
  const admin = adminClient(c.env);
  const before = await loadCategory(admin, id);
  if (patch.isActive === false && before.is_active) await assertNoActiveProducts(admin, id);

  const { data, error } = await admin
    .from("categories")
    .update({ ...categoryUpdateRow(patch), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select(CATEGORY_COLUMNS)
    .maybeSingle();
  if (error) throw dbFailure("Failed to update category", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Category not found");

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "category.update",
    entityType: "category",
    entityId: id,
    before,
    after: data
  });
  return c.json(mapCategory(data as CategoryRow));
});

// «Видалення» категорії = деактивація.
adminCatalog.delete("/admin/categories/:categoryId", async (c) => {
  const id = parseId(c.req.param("categoryId"), "Category");
  const admin = adminClient(c.env);
  const before = await loadCategory(admin, id);
  if (!before.is_active) return c.body(null, 204);

  await assertNoActiveProducts(admin, id);

  const { error } = await admin
    .from("categories")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw dbFailure("Failed to deactivate category", error);

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "category.deactivate",
    entityType: "category",
    entityId: id,
    before,
    after: { ...before, is_active: false }
  });
  return c.body(null, 204);
});

// --- Товари ------------------------------------------------------------------

adminCatalog.get("/admin/products", async (c) => {
  const { page, limit, q, includeInactive } = parseQuery(productListQuery, c.req.query());
  const from = (page - 1) * limit;
  const admin = adminClient(c.env);

  let query = admin.from("products").select(productSummarySelect, { count: "exact" });
  if (!includeInactive) query = query.eq("is_active", true);
  if (q) {
    const filter = await productQueryFilter(admin, q);
    if (!filter) return c.json({ items: [], page, limit, total: 0, hasMore: false });
    query = query.or(filter);
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);
  if (error) throw dbFailure("Failed to load products", error);

  const total = count ?? 0;
  return c.json({
    items: ((data ?? []) as unknown as ProductRow[]).map(mapProductSummary),
    page,
    limit,
    total,
    hasMore: from + limit < total
  });
});

adminCatalog.get("/admin/products/:productId", async (c) => {
  const id = parseId(c.req.param("productId"), "Product");
  return c.json(await loadAdminProduct(adminClient(c.env), id));
});

/** Перевіряє, що категорія є, до виклику SQL: так адмін отримує 422 з полем, а не FK-помилку. */
async function assertCategoryExists(admin: ReturnType<typeof adminClient>, categoryId: string) {
  const { data, error } = await admin.from("categories").select("id").eq("id", categoryId).maybeSingle();
  if (error) throw dbFailure("Failed to load category", error);
  if (!data) {
    throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", [
      { field: "categoryId", message: "Category does not exist" }
    ]);
  }
}

async function saveProduct(
  admin: ReturnType<typeof adminClient>,
  productId: string | null,
  payload: ReturnType<typeof buildProductPayload>
): Promise<string> {
  const { data, error } = await admin.rpc("admin_save_product", {
    p_product_id: productId,
    p_payload: payload
  });
  if (error) throw dbFailure("Failed to save product", error);
  return data as string;
}

adminCatalog.post("/admin/products", async (c) => {
  const payload = buildProductPayload(await parseJson(c, productAggregateSchema));
  const admin = adminClient(c.env);
  await assertCategoryExists(admin, payload.category_id);

  const id = await saveProduct(admin, null, payload);
  const product = await loadAdminProduct(admin, id);

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "product.create",
    entityType: "product",
    entityId: id,
    after: { name: product.name, slug: product.slug, basePriceMinor: product.basePriceMinor }
  });
  return c.json(product, 201);
});

adminCatalog.put("/admin/products/:productId", async (c) => {
  const id = parseId(c.req.param("productId"), "Product");
  const payload = buildProductPayload(await parseJson(c, productAggregateSchema));
  const admin = adminClient(c.env);
  const before = await loadAdminProduct(admin, id);
  await assertCategoryExists(admin, payload.category_id);

  await saveProduct(admin, id, payload);
  const product = await loadAdminProduct(admin, id);

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "product.replace",
    entityType: "product",
    entityId: id,
    before: { name: before.name, slug: before.slug, basePriceMinor: before.basePriceMinor, isActive: before.isActive },
    after: { name: product.name, slug: product.slug, basePriceMinor: product.basePriceMinor, isActive: product.isActive }
  });
  return c.json(product);
});

// Деактивація, не фізичне видалення: на товар посилаються замовлення й дизайни.
adminCatalog.delete("/admin/products/:productId", async (c) => {
  const id = parseId(c.req.param("productId"), "Product");
  const admin = adminClient(c.env);
  const { data, error } = await admin
    .from("products")
    .select("id,is_active")
    .eq("id", id)
    .maybeSingle();
  if (error) throw dbFailure("Failed to load product", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Product not found");
  if (!(data as { is_active: boolean }).is_active) return c.body(null, 204);

  const { error: updateError } = await admin
    .from("products")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (updateError) throw dbFailure("Failed to deactivate product", updateError);

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "product.deactivate",
    entityType: "product",
    entityId: id,
    before: { isActive: true },
    after: { isActive: false }
  });
  return c.body(null, 204);
});

// --- Варіанти ----------------------------------------------------------------

adminCatalog.patch("/admin/variants/:variantId", async (c) => {
  const id = parseId(c.req.param("variantId"), "Variant");
  const patch = await parseJson(c, variantPatchSchema);
  const admin = adminClient(c.env);

  const columns = "id,sku,color_name,color_hex,size,price_delta_minor,stock_quantity,mockup_file_id,is_active";
  const { data: before, error: loadError } = await admin
    .from("product_variants")
    .select(columns)
    .eq("id", id)
    .maybeSingle();
  if (loadError) throw dbFailure("Failed to load variant", loadError);
  if (!before) throw new AppError(404, "NOT_FOUND", "Variant not found");

  const { data, error } = await admin
    .from("product_variants")
    .update({ ...variantUpdateRow(patch), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select(columns)
    .maybeSingle();
  if (error) throw dbFailure("Failed to update variant", error);
  if (!data) throw new AppError(404, "NOT_FOUND", "Variant not found");

  await writeAudit(admin, {
    actorId: c.get("user").id,
    action: "variant.update",
    entityType: "product_variant",
    entityId: id,
    before,
    after: data
  });

  const row = data as {
    id: string;
    sku: string;
    color_name: string;
    color_hex: string;
    size: string;
    price_delta_minor: number;
    stock_quantity: number;
    mockup_file_id: string | null;
    is_active: boolean;
  };
  return c.json({
    id: row.id,
    sku: row.sku,
    colorName: row.color_name,
    colorHex: row.color_hex,
    size: row.size,
    priceDeltaMinor: row.price_delta_minor,
    stockQuantity: row.stock_quantity,
    mockupUrl: row.mockup_file_id ? fileUrl(row.mockup_file_id) : null,
    isActive: row.is_active
  });
});
