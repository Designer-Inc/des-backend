import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import {
  aggregateIssues,
  buildProductPayload,
  categoryCreateSchema,
  categoryInsertRow,
  categoryPatchSchema,
  categoryUpdateRow,
  mapCatalogDbError,
  productAggregateSchema,
  slugify,
  variantPatchSchema,
  variantUpdateRow
} from "./catalog-admin";

const CATEGORY_ID = "c0000000-0000-4000-8000-000000000004";

function validProduct(overrides: Record<string, unknown> = {}) {
  return {
    name: "Eco Tote",
    categoryId: CATEGORY_ID,
    basePriceMinor: 42000,
    variants: [
      { sku: "TOTE-NAT-OS", colorName: "Natural", colorHex: "#D9C7A3", size: "One size", stockQuantity: 30 }
    ],
    printAreas: [{ name: "front", widthMm: 300, heightMm: 350 }],
    ...overrides
  };
}

describe("slugify", () => {
  it("transliterates Ukrainian names", () => {
    expect(slugify("Футболка Оверсайз")).toBe("futbolka-oversaiz");
    expect(slugify("Худі «Київ»")).toBe("khudi-kyiv");
    expect(slugify("Щастя їжак")).toBe("shchastia-izhak");
  });

  it("keeps latin names, strips punctuation and edges", () => {
    expect(slugify("  Eco Tote Bag!! ")).toBe("eco-tote-bag");
    expect(slugify("A/B  c")).toBe("a-b-c");
  });

  it("drops apostrophes inside a word", () => {
    expect(slugify("Об'ємна чашка")).toBe("obiemna-chashka");
  });

  it("returns an empty string when nothing usable is left", () => {
    expect(slugify("!!!")).toBe("");
  });

  it("never ends with a hyphen after truncation", () => {
    const slug = slugify(`${"a".repeat(79)} b`);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("category schemas", () => {
  it("applies defaults and derives slug from the name", () => {
    const row = categoryInsertRow(categoryCreateSchema.parse({ name: "Одяг" }));
    expect(row).toEqual({ name: "Одяг", slug: "odiah", description: null, position: 0, is_active: true });
  });

  it("keeps an explicit slug", () => {
    const row = categoryInsertRow(categoryCreateSchema.parse({ name: "Одяг", slug: "apparel", position: 2 }));
    expect(row.slug).toBe("apparel");
    expect(row.position).toBe(2);
  });

  it("rejects a name that cannot produce a slug", () => {
    expect(() => categoryInsertRow(categoryCreateSchema.parse({ name: "!!" }))).toThrow(AppError);
  });

  it("rejects bad slug and short name", () => {
    expect(categoryCreateSchema.safeParse({ name: "A" }).success).toBe(false);
    expect(categoryCreateSchema.safeParse({ name: "Одяг", slug: "Bad Slug" }).success).toBe(false);
    expect(categoryCreateSchema.safeParse({ name: "Одяг", slug: "-bad" }).success).toBe(false);
  });

  it("patch needs at least one field and only updates what was sent", () => {
    expect(categoryPatchSchema.safeParse({}).success).toBe(false);
    const patch = categoryPatchSchema.parse({ isActive: false, description: null });
    expect(categoryUpdateRow(patch)).toEqual({ is_active: false, description: null });
  });
});

describe("variant patch", () => {
  it("accepts partial updates inside the contract limits", () => {
    expect(variantUpdateRow(variantPatchSchema.parse({ stockQuantity: 0 }))).toEqual({ stock_quantity: 0 });
    expect(variantUpdateRow(variantPatchSchema.parse({ priceDeltaMinor: -500, isActive: false }))).toEqual({
      price_delta_minor: -500,
      is_active: false
    });
  });

  it("rejects empty, negative stock and out-of-range delta", () => {
    expect(variantPatchSchema.safeParse({}).success).toBe(false);
    expect(variantPatchSchema.safeParse({ stockQuantity: -1 }).success).toBe(false);
    expect(variantPatchSchema.safeParse({ priceDeltaMinor: 1_000_001 }).success).toBe(false);
    expect(variantPatchSchema.safeParse({ stockQuantity: 1.5 }).success).toBe(false);
  });
});

describe("product aggregate schema", () => {
  it("fills contract defaults", () => {
    const parsed = productAggregateSchema.parse(validProduct());
    expect(parsed.currency).toBe("UAH");
    expect(parsed.productionMethod).toBe("dtg");
    expect(parsed.isActive).toBe(true);
    expect(parsed.isCustomizable).toBe(true);
    expect(parsed.variants[0].isActive).toBe(true);
    expect(parsed.variants[0].priceDeltaMinor).toBe(0);
    expect(parsed.printAreas[0]).toMatchObject({ offsetXMm: 0, offsetYMm: 0, mockupPxPerMm: 3.7795, minDpi: 150 });
    expect(parsed.discountTiers).toEqual([]);
    expect(parsed.images).toEqual([]);
  });

  it.each([
    ["zero price (FR-40: price > 0)", { basePriceMinor: 0 }],
    ["fractional price", { basePriceMinor: 10.5 }],
    ["no variants", { variants: [] }],
    ["no print areas", { printAreas: [] }],
    ["bad category id", { categoryId: "nope" }],
    ["lowercase currency", { currency: "uah" }],
    ["unknown production method", { productionMethod: "screen" }],
    ["short name", { name: "A" }]
  ])("rejects %s", (_label, override) => {
    expect(productAggregateSchema.safeParse(validProduct(override)).success).toBe(false);
  });

  it("rejects malformed variant and print area values", () => {
    const badHex = validProduct({
      variants: [{ sku: "X", colorName: "Red", colorHex: "red", size: "M", stockQuantity: 1 }]
    });
    const negativeStock = validProduct({
      variants: [{ sku: "X", colorName: "Red", colorHex: "#ff0000", size: "M", stockQuantity: -1 }]
    });
    const spacedSku = validProduct({
      variants: [{ sku: "X Y", colorName: "Red", colorHex: "#ff0000", size: "M", stockQuantity: 1 }]
    });
    const lowDpi = validProduct({ printAreas: [{ name: "front", widthMm: 100, heightMm: 100, minDpi: 50 }] });
    const zeroWidth = validProduct({ printAreas: [{ name: "front", widthMm: 0, heightMm: 100 }] });
    for (const bad of [badHex, negativeStock, spacedSku, lowDpi, zeroWidth]) {
      expect(productAggregateSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("aggregate cross checks", () => {
  const variant = (sku: string, colorName: string, size: string, id?: string) => ({
    sku,
    colorName,
    colorHex: "#000000",
    size,
    stockQuantity: 1,
    ...(id ? { id } : {})
  });

  it("accepts a clean aggregate", () => {
    expect(aggregateIssues(productAggregateSchema.parse(validProduct()))).toEqual([]);
  });

  it("finds duplicate sku regardless of case", () => {
    const input = productAggregateSchema.parse(
      validProduct({ variants: [variant("TS-1", "Black", "M"), variant("ts-1", "White", "M")] })
    );
    expect(aggregateIssues(input).map((i) => i.message)).toEqual(['sku "ts-1" is duplicated']);
  });

  it("finds duplicate colour and size pairs", () => {
    const input = productAggregateSchema.parse(
      validProduct({ variants: [variant("A", "Black", "M"), variant("B", "black", "m")] })
    );
    expect(aggregateIssues(input)).toHaveLength(1);
    expect(aggregateIssues(input)[0].message).toContain("color and size");
  });

  it("finds duplicate ids, print area names, tiers and image slots", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const file = "22222222-2222-4222-8222-222222222222";
    const input = productAggregateSchema.parse(
      validProduct({
        variants: [variant("A", "Black", "M", id), variant("B", "Black", "L", id)],
        printAreas: [
          { name: "Front", widthMm: 100, heightMm: 100 },
          { name: "front", widthMm: 100, heightMm: 100 }
        ],
        discountTiers: [
          { minQuantity: 10, discountPercent: 5 },
          { minQuantity: 10, discountPercent: 7 }
        ],
        images: [
          { fileId: file, position: 0 },
          { fileId: file, position: 0 }
        ]
      })
    );
    const fields = aggregateIssues(input).map((i) => i.field);
    expect(fields).toEqual(["variants", "printAreas", "discountTiers", "images", "images"]);
  });

  it("buildProductPayload throws 422 with details for duplicates", () => {
    const input = productAggregateSchema.parse(
      validProduct({ variants: [variant("A", "Black", "M"), variant("A", "White", "L")] })
    );
    try {
      buildProductPayload(input);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(422);
      expect((error as AppError).details?.[0].field).toBe("variants");
    }
  });
});

describe("buildProductPayload", () => {
  it("maps camelCase input to the snake_case payload of admin_save_product", () => {
    const payload = buildProductPayload(
      productAggregateSchema.parse(
        validProduct({
          slug: "eco-tote",
          description: "Сумка",
          productionMethod: "dtf",
          fabricType: "canvas",
          discountTiers: [{ minQuantity: 10, discountPercent: 5 }],
          images: [{ fileId: "22222222-2222-4222-8222-222222222222", position: 0, alt: "Фронт" }]
        })
      )
    );

    expect(payload).toMatchObject({
      category_id: CATEGORY_ID,
      name: "Eco Tote",
      slug: "eco-tote",
      description: "Сумка",
      base_price_minor: 42000,
      currency: "UAH",
      production_method: "dtf",
      fabric_type: "canvas",
      is_active: true,
      is_customizable: true
    });
    expect(payload.variants[0]).toEqual({
      id: null,
      sku: "TOTE-NAT-OS",
      color_name: "Natural",
      color_hex: "#d9c7a3",
      size: "One size",
      price_delta_minor: 0,
      stock_quantity: 30,
      mockup_file_id: null,
      is_active: true
    });
    expect(payload.print_areas[0]).toEqual({
      id: null,
      name: "front",
      width_mm: 300,
      height_mm: 350,
      offset_x_mm: 0,
      offset_y_mm: 0,
      mockup_px_per_mm: 3.7795,
      min_dpi: 150
    });
    expect(payload.discount_tiers).toEqual([{ min_quantity: 10, discount_percent: 5, is_active: true }]);
    expect(payload.images).toEqual([
      { file_id: "22222222-2222-4222-8222-222222222222", position: 0, alt: "Фронт" }
    ]);
  });

  it("derives slug from the name when it is not given", () => {
    const payload = buildProductPayload(productAggregateSchema.parse(validProduct({ name: "Худі Класичне" })));
    expect(payload.slug).toBe("khudi-klasychne");
  });

  it("refuses a name with no usable slug characters", () => {
    expect(() => buildProductPayload(productAggregateSchema.parse(validProduct({ name: "!!" })))).toThrow(AppError);
  });
});

describe("mapCatalogDbError", () => {
  it("maps SQL function errors to HTTP statuses", () => {
    expect(mapCatalogDbError({ code: "P0002" })?.status).toBe(404);
    expect(mapCatalogDbError({ code: "22023", message: "variant x does not belong to product" })?.status).toBe(422);
    expect(mapCatalogDbError({ code: "23514" })?.status).toBe(422);
    expect(mapCatalogDbError({ code: "22P02" })?.status).toBe(422);
  });

  it("explains which unique value clashed", () => {
    const slug = mapCatalogDbError({ code: "23505", message: 'duplicate key value violates unique constraint "products_slug_key"' });
    const sku = mapCatalogDbError({ code: "23505", message: 'duplicate key value violates unique constraint "product_variants_sku_key"' });
    const pair = mapCatalogDbError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "product_variants_product_id_color_name_size_key"'
    });
    expect([slug?.status, sku?.status, pair?.status]).toEqual([409, 409, 409]);
    expect(slug?.message).toBe("Slug is already in use");
    expect(sku?.message).toBe("SKU is already in use");
    expect(pair?.message).toBe("Variant with this color and size already exists");
  });

  it("reports a print area in use as a conflict and leaves unknown codes alone", () => {
    const used = mapCatalogDbError({ code: "23503", message: "print area is used by designs and cannot be removed" });
    expect(used?.status).toBe(409);
    expect(used?.message).toBe("Print area is used by designs and cannot be removed");
    expect(mapCatalogDbError({ code: "XX000" })).toBeNull();
    expect(mapCatalogDbError({})).toBeNull();
  });
});
