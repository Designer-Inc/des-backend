// Чиста логіка адмінки каталогу (FR-40): схеми запитів, slug, перехресні
// перевірки агрегату товару й перетворення у payload для SQL-функції
// public.admin_save_product. Нічого не знає про Hono і Supabase, тому
// повністю покривається unit-тестами.
import { z } from "zod";
import { AppError, type ValidationDetail } from "./errors";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Транслітерація за національною системою (КМУ № 55, 2010), спрощено: «зг» -> «zgh» не розрізняємо.
const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh",
  з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts",
  ч: "ch", ш: "sh", щ: "shch", ю: "iu", я: "ia", ь: "", "'": "", "’": "", ʼ: ""
};

/** Slug з назви: кирилицю транслітеруємо, решту нормалізуємо до [a-z0-9-]. */
export function slugify(value: string): string {
  const latin = Array.from(value.toLocaleLowerCase("uk"))
    .map((char) => TRANSLIT[char] ?? char)
    .join("");
  return latin
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

const slugSchema = z.string().trim().min(1).max(80).regex(SLUG_PATTERN, "slug: a-z, 0-9 and hyphens");

// --- Категорії ---------------------------------------------------------------

const categoryFields = {
  name: z.string().trim().min(2).max(100),
  slug: slugSchema,
  description: z.string().trim().max(1000).nullable(),
  position: z.number().int().min(0).max(10_000),
  isActive: z.boolean()
};

export const categoryCreateSchema = z.object({
  name: categoryFields.name,
  slug: categoryFields.slug.optional(),
  description: categoryFields.description.optional(),
  position: categoryFields.position.default(0),
  isActive: categoryFields.isActive.default(true)
});

export const categoryPatchSchema = z
  .object({
    name: categoryFields.name,
    slug: categoryFields.slug,
    description: categoryFields.description,
    position: categoryFields.position,
    isActive: categoryFields.isActive
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");

export type CategoryCreate = z.infer<typeof categoryCreateSchema>;
export type CategoryPatch = z.infer<typeof categoryPatchSchema>;

/** Рядок для INSERT у categories. Порожній slug береться з назви. */
export function categoryInsertRow(input: CategoryCreate) {
  const slug = input.slug ?? slugify(input.name);
  if (!slug) {
    throw new AppError(422, "VALIDATION_ERROR", "Cannot derive slug from name", [
      { field: "slug", message: "Provide slug in latin letters, digits and hyphens" }
    ]);
  }
  return {
    name: input.name,
    slug,
    description: input.description ?? null,
    position: input.position,
    is_active: input.isActive
  };
}

/** Поля для UPDATE: лише передані (PATCH не затирає решту). */
export function categoryUpdateRow(input: CategoryPatch) {
  const row: Record<string, unknown> = {};
  if (input.name !== undefined) row.name = input.name;
  if (input.slug !== undefined) row.slug = input.slug;
  if (input.description !== undefined) row.description = input.description;
  if (input.position !== undefined) row.position = input.position;
  if (input.isActive !== undefined) row.is_active = input.isActive;
  return row;
}

// --- Товар -------------------------------------------------------------------

const variantInputSchema = z.object({
  id: z.guid().nullish(),
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, "sku: latin letters, digits, . _ -"),
  colorName: z.string().trim().min(1).max(50),
  colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "colorHex must look like #aabbcc"),
  size: z.string().trim().min(1).max(20),
  priceDeltaMinor: z.number().int().min(-1_000_000).max(1_000_000).default(0),
  stockQuantity: z.number().int().min(0).max(1_000_000),
  mockupFileId: z.guid().nullish(),
  isActive: z.boolean().default(true)
});

const printAreaInputSchema = z.object({
  id: z.guid().nullish(),
  name: z.string().trim().min(1).max(100),
  widthMm: z.number().min(1).max(5000),
  heightMm: z.number().min(1).max(5000),
  offsetXMm: z.number().min(-5000).max(5000).default(0),
  offsetYMm: z.number().min(-5000).max(5000).default(0),
  mockupPxPerMm: z.number().min(0.1).max(100).default(3.7795),
  minDpi: z.number().int().min(72).max(1200).default(150)
});

const discountTierInputSchema = z.object({
  id: z.guid().nullish(),
  minQuantity: z.number().int().min(1).max(500),
  discountPercent: z.number().min(0).max(100),
  isActive: z.boolean().default(true)
});

const imageInputSchema = z.object({
  id: z.guid().nullish(),
  fileId: z.guid(),
  position: z.number().int().min(0).max(100),
  alt: z.string().trim().max(200).nullish()
});

export const productAggregateSchema = z.object({
  name: z.string().trim().min(2).max(140),
  slug: slugSchema.optional(),
  categoryId: z.guid(),
  description: z.string().trim().max(5000).nullish(),
  // FR-40: «Ціна > 0». Контракт допускає 0, але специфікація суворіша, тримаємося її.
  basePriceMinor: z.number().int().min(1).max(100_000_000),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "currency must be a 3-letter ISO code")
    .default("UAH"),
  productionMethod: z.enum(["dtg", "dtf", "sublimation"]).default("dtg"),
  fabricType: z.string().trim().max(100).nullish(),
  isActive: z.boolean().default(true),
  isCustomizable: z.boolean().default(true),
  images: z.array(imageInputSchema).max(20).default([]),
  variants: z.array(variantInputSchema).min(1).max(300),
  printAreas: z.array(printAreaInputSchema).min(1).max(10),
  discountTiers: z.array(discountTierInputSchema).max(20).default([])
});

export type ProductAggregateInput = z.infer<typeof productAggregateSchema>;

export const variantPatchSchema = z
  .object({
    priceDeltaMinor: z.number().int().min(-1_000_000).max(1_000_000),
    stockQuantity: z.number().int().min(0).max(1_000_000),
    isActive: z.boolean()
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");

export type VariantPatch = z.infer<typeof variantPatchSchema>;

export function variantUpdateRow(input: VariantPatch) {
  const row: Record<string, unknown> = {};
  if (input.priceDeltaMinor !== undefined) row.price_delta_minor = input.priceDeltaMinor;
  if (input.stockQuantity !== undefined) row.stock_quantity = input.stockQuantity;
  if (input.isActive !== undefined) row.is_active = input.isActive;
  return row;
}

function duplicates<T>(items: T[], key: (item: T) => string): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) dup.add(value);
    seen.add(value);
  }
  return [...dup];
}

/**
 * Перевірки, які схема окремого поля не бачить: унікальність усередині
 * запиту. БД їх теж гарантує (unique), але без цього адмін отримав би
 * загальне 409 без підказки, який саме рядок дублюється.
 */
export function aggregateIssues(input: ProductAggregateInput): ValidationDetail[] {
  const issues: ValidationDetail[] = [];
  const dupIssue = (field: string, label: string, values: string[]) => {
    for (const value of values) issues.push({ field, message: `${label} "${value}" is duplicated` });
  };

  dupIssue("variants", "sku", duplicates(input.variants, (v) => v.sku.toLowerCase()));
  dupIssue(
    "variants",
    "color and size",
    duplicates(input.variants, (v) => `${v.colorName.toLowerCase()} / ${v.size.toLowerCase()}`)
  );
  dupIssue(
    "variants",
    "id",
    duplicates(
      input.variants.filter((v) => v.id),
      (v) => v.id as string
    )
  );
  dupIssue("printAreas", "name", duplicates(input.printAreas, (a) => a.name.toLowerCase()));
  dupIssue(
    "printAreas",
    "id",
    duplicates(
      input.printAreas.filter((a) => a.id),
      (a) => a.id as string
    )
  );
  dupIssue("discountTiers", "minQuantity", duplicates(input.discountTiers, (t) => String(t.minQuantity)));
  dupIssue("images", "position", duplicates(input.images, (i) => String(i.position)));
  dupIssue("images", "fileId", duplicates(input.images, (i) => i.fileId.toLowerCase()));

  return issues;
}

/** Валідує перехресні правила й будує payload (snake_case) для admin_save_product. */
export function buildProductPayload(input: ProductAggregateInput) {
  const issues = aggregateIssues(input);
  if (issues.length > 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", issues);
  }

  const slug = input.slug ?? slugify(input.name);
  if (!slug) {
    throw new AppError(422, "VALIDATION_ERROR", "Cannot derive slug from name", [
      { field: "slug", message: "Provide slug in latin letters, digits and hyphens" }
    ]);
  }

  return {
    category_id: input.categoryId,
    name: input.name,
    slug,
    description: input.description ?? null,
    base_price_minor: input.basePriceMinor,
    currency: input.currency,
    production_method: input.productionMethod,
    fabric_type: input.fabricType ?? null,
    is_active: input.isActive,
    is_customizable: input.isCustomizable,
    variants: input.variants.map((variant) => ({
      id: variant.id ?? null,
      sku: variant.sku,
      color_name: variant.colorName,
      color_hex: variant.colorHex.toLowerCase(),
      size: variant.size,
      price_delta_minor: variant.priceDeltaMinor,
      stock_quantity: variant.stockQuantity,
      mockup_file_id: variant.mockupFileId ?? null,
      is_active: variant.isActive
    })),
    print_areas: input.printAreas.map((area) => ({
      id: area.id ?? null,
      name: area.name,
      width_mm: area.widthMm,
      height_mm: area.heightMm,
      offset_x_mm: area.offsetXMm,
      offset_y_mm: area.offsetYMm,
      mockup_px_per_mm: area.mockupPxPerMm,
      min_dpi: area.minDpi
    })),
    discount_tiers: input.discountTiers.map((tier) => ({
      min_quantity: tier.minQuantity,
      discount_percent: tier.discountPercent,
      is_active: tier.isActive
    })),
    images: input.images.map((image) => ({
      file_id: image.fileId,
      position: image.position,
      alt: image.alt ?? null
    }))
  };
}

export type ProductPayload = ReturnType<typeof buildProductPayload>;

/**
 * Помилка Postgres -> HTTP. Коди описані в коментарі до
 * migrations/20261206130000_admin_save_product.sql.
 */
export function mapCatalogDbError(error: { code?: string; message?: string; details?: string }): AppError | null {
  switch (error.code) {
    case "P0002":
      return new AppError(404, "NOT_FOUND", "Product not found");
    case "22023":
      return new AppError(422, "VALIDATION_ERROR", "Request validation failed", [
        { message: error.message ?? "Invalid reference" }
      ]);
    case "23503":
      return new AppError(409, "CONFLICT", conflictMessage(error));
    case "23505":
      return new AppError(409, "CONFLICT", conflictMessage(error));
    case "23514":
    case "22P02":
    case "22003":
      return new AppError(422, "VALIDATION_ERROR", "Request validation failed", [
        { message: error.message ?? "Value out of range" }
      ]);
    default:
      return null;
  }
}

function conflictMessage(error: { code?: string; message?: string; details?: string }): string {
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  if (/slug/.test(text)) return "Slug is already in use";
  if (/sku/.test(text)) return "SKU is already in use";
  if (/color_name/.test(text)) return "Variant with this color and size already exists";
  if (/print area is used/.test(text)) return "Print area is used by designs and cannot be removed";
  if (/category_id|categories/.test(text)) return "Category does not exist";
  if (/discount_tiers/.test(text)) return "Discount tier for this quantity already exists";
  return "Conflicts with existing data";
}
