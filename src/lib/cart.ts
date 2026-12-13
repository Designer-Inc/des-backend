import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "./errors";
import {
  canvasDpiWarnings,
  type CanvasImageObject,
  type DpiWarning
} from "./dpi";
import { deliveryQuote } from "./delivery";
import { personalizationMismatch, type OrderListRow } from "./personalization-order";
import { lineAmounts, pickDiscount, type DiscountTier } from "./pricing";

export interface CartItemInput {
  productId: string;
  variantId: string;
  designId?: string | null;
  quantity: number;
  isSample?: boolean;
  personalizationListId?: string | null;
  personalizationTextElementId?: string | null;
}

export interface CartWarning {
  code:
    | "DPI_WARNING"
    | "DPI_TOO_LOW"
    | "OUT_OF_STOCK"
    | "PERSONALIZATION_MISMATCH"
    | "DESIGN_UNAVAILABLE"
    | "DESIGN_NOT_ORDERABLE";
  message: string;
  position?: number;
}

export interface CartLineQuote {
  position: number;
  productId: string;
  variantId: string;
  designId?: string | null;
  quantity: number;
  unitPriceMinor: number;
  discountPercent: number;
  lineSubtotalMinor: number;
  lineDiscountMinor: number;
  lineTotalMinor: number;
  isSample: boolean;
  stockAvailable: boolean;
  warnings: CartWarning[];
}

export interface CartQuote {
  currency: string;
  lines: CartLineQuote[];
  subtotalMinor: number;
  discountMinor: number;
  /**
   * Earliest end (ISO) of a time-boxed promotion applied to any line; null when
   * every applied discount is permanent or there is none.
   */
  discountEndsAt: string | null;
  deliveryMinor: number;
  /** YYYY-MM-DD (Europe/Kyiv); null when no delivery point was chosen. */
  estimatedDeliveryDate: string | null;
  /** Delivery lands on or before Dec 31; null when no delivery point was chosen. */
  arrivesBeforeNewYear: boolean | null;
  totalMinor: number;
  warnings: CartWarning[];
}

export interface QuotedLine extends CartLineQuote {
  productName: string;
  variantName: string;
  authorBonusPercent: number;
  designVersionId: string | null;
  designAuthorId: string | null;
  needsSnapshot: boolean;
  personalizationListId: string | null;
  personalizationTextElementId: string | null;
  snapshotSource: {
    canvas: unknown;
    printAreaId: string;
    rightsConfirmedAt: string | null;
    rightsDocumentVersion: string | null;
  } | null;
}

export interface CartQuoteResult {
  quote: CartQuote;
  lines: QuotedLine[];
}

interface ProductRow {
  id: string;
  name: string;
  base_price_minor: number;
  currency: string;
  is_active: boolean;
}

interface VariantRow {
  id: string;
  product_id: string;
  color_name: string;
  size: string;
  price_delta_minor: number;
  stock_quantity: number;
  is_active: boolean;
}

interface DesignRow {
  id: string;
  author_id: string;
  status: string;
  base_product_id: string;
  print_area_id: string;
  current_version_id: string | null;
  canvas: { objects?: CanvasImageObject[] };
  author_bonus_percent: number | string;
  rights_confirmed_at: string | null;
  rights_document_version: string | null;
}

interface PrintAreaRow {
  id: string;
  width_mm: number;
  height_mm: number;
  mockup_px_per_mm: number | string;
}

interface DesignVersionRow {
  id: string;
  canvas: { objects?: CanvasImageObject[] };
  print_area_id: string;
  author_bonus_percent: number | string;
}

interface FileRow {
  id: string;
  width_px: number | null;
}

export interface QuoteOptions {
  userId: string | null;
  delivery?: { cityId: string; warehouseId: string; items?: CartItemInput[] } | null;
  /** Clock for promotions and delivery estimates; tests inject a fixed instant. */
  now?: Date;
}

function isOrderableStatus(status: string): boolean {
  return status === "draft" || status === "rejected";
}

async function loadFiles(
  admin: SupabaseClient,
  objects: CanvasImageObject[]
): Promise<Map<string, number>> {
  const ids = [...new Set(objects.map((object) => object.fileId).filter(Boolean))];
  if (ids.length === 0) return new Map();

  const { data, error } = await admin
    .from("files")
    .select("id,width_px")
    .in("id", ids as string[]);

  if (error) {
    console.error("Failed to load file sizes for DPI", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate DPI");
  }

  return new Map(
    ((data ?? []) as FileRow[])
      .filter((row) => row.width_px !== null)
      .map((row) => [row.id, Number(row.width_px)])
  );
}

async function dpiWarningsForDesign(
  admin: SupabaseClient,
  design: DesignRow,
  version: DesignVersionRow | null,
  position: number
): Promise<CartWarning[]> {
  const canvas = version?.canvas ?? design.canvas;
  const objects = Array.isArray(canvas?.objects) ? canvas.objects : [];
  if (!objects.some((object) => String(object.type ?? "").toLowerCase() === "image")) return [];

  const { data: areaData, error: areaError } = await admin
    .from("print_areas")
    .select("id,width_mm,height_mm,mockup_px_per_mm")
    .eq("id", version?.print_area_id ?? design.print_area_id)
    .maybeSingle();

  if (areaError) {
    console.error("Failed to load print area for DPI", areaError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate DPI");
  }
  if (!areaData) return [];

  const area = areaData as unknown as PrintAreaRow;
  const fileWidths = await loadFiles(admin, objects);
  return canvasDpiWarnings(objects, Number(area.mockup_px_per_mm), fileWidths).map(
    (warning: DpiWarning) => ({ ...warning, position })
  );
}

export async function quoteCart(
  admin: SupabaseClient,
  items: CartItemInput[],
  options: QuoteOptions
): Promise<CartQuoteResult> {
  const lines: QuotedLine[] = [];
  const now = options.now ?? new Date();
  let discountEndsAt: string | null = null;

  for (const [index, item] of items.entries()) {
    const position = index + 1;
    const quantity = item.quantity;
    const isSample = item.isSample === true;

    if (isSample && quantity !== 1) {
      throw new AppError(
        422,
        "VALIDATION_ERROR",
        "Пробний зразок замовляють у кількості 1",
        [{ field: `items[${index}].quantity`, message: "must be 1 for a sample" }]
      );
    }

    const { data: productData, error: productError } = await admin
      .from("products")
      .select("id,name,base_price_minor,currency,is_active")
      .eq("id", item.productId)
      .maybeSingle();

    if (productError) {
      console.error("Failed to load product for quote", productError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
    }
    const product = productData as unknown as ProductRow | null;
    if (!product || !product.is_active) {
      throw new AppError(404, "NOT_FOUND", "Товар недоступний");
    }

    const { data: variantData, error: variantError } = await admin
      .from("product_variants")
      .select("id,product_id,color_name,size,price_delta_minor,stock_quantity,is_active")
      .eq("id", item.variantId)
      .eq("product_id", product.id)
      .maybeSingle();

    if (variantError) {
      console.error("Failed to load variant for quote", variantError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
    }
    const variant = variantData as unknown as VariantRow | null;
    if (!variant || !variant.is_active) {
      throw new AppError(404, "NOT_FOUND", "Варіант товару недоступний");
    }

    const { data: tierData, error: tierError } = await admin
      .from("discount_tiers")
      .select("product_id,min_quantity,discount_percent,is_active,starts_at,ends_at")
      .or(`product_id.eq.${product.id},product_id.is.null`)
      .eq("is_active", true);

    if (tierError) {
      console.error("Failed to load discount tiers", tierError);
      throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
    }

    const discount = pickDiscount(
      (tierData ?? []) as DiscountTier[],
      product.id,
      quantity,
      now
    );
    const amounts = lineAmounts(
      product.base_price_minor + variant.price_delta_minor,
      quantity,
      discount.percent,
      isSample
    );
    if (
      discount.endsAt &&
      amounts.lineDiscountMinor > 0 &&
      (discountEndsAt === null || discount.endsAt < discountEndsAt)
    ) {
      discountEndsAt = discount.endsAt;
    }

    const warnings: CartWarning[] = [];
    const stockAvailable = variant.stock_quantity >= quantity;
    if (!stockAvailable) {
      warnings.push({
        code: "OUT_OF_STOCK",
        message: "Недостатньо залишку для цієї кількості",
        position
      });
    }

    let design: DesignRow | null = null;
    let version: DesignVersionRow | null = null;
    let needsSnapshot = false;
    let authorBonusPercent = 0;

    if (item.designId) {
      const { data: designData, error: designError } = await admin
        .from("designs")
        .select(
          "id,author_id,status,base_product_id,print_area_id,current_version_id,canvas,author_bonus_percent,rights_confirmed_at,rights_document_version"
        )
        .eq("id", item.designId)
        .maybeSingle();

      if (designError) {
        console.error("Failed to load design for quote", designError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
      }
      design = designData as unknown as DesignRow | null;
      if (!design) {
        throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
      }

      if (design.base_product_id !== product.id) {
        warnings.push({
          code: "DESIGN_UNAVAILABLE",
          message: "Дизайн створено для іншого товару",
          position
        });
      } else if (design.status === "published") {
        if (!design.current_version_id) {
          throw new AppError(500, "INTERNAL_ERROR", "Published design has no version");
        }
        const { data: versionData, error: versionError } = await admin
          .from("design_versions")
          .select("id,canvas,print_area_id,author_bonus_percent")
          .eq("id", design.current_version_id)
          .maybeSingle();
        if (versionError) {
          console.error("Failed to load design version", versionError);
          throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
        }
        version = versionData as unknown as DesignVersionRow | null;
        authorBonusPercent = Number(
          version?.author_bonus_percent ?? design.author_bonus_percent
        );
      } else if (isOrderableStatus(design.status)) {
        if (!options.userId || design.author_id !== options.userId) {
          // Do not reveal someone else's private draft.
          throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
        }
        version = {
          id: "",
          canvas: design.canvas,
          print_area_id: design.print_area_id,
          author_bonus_percent: design.author_bonus_percent
        };
        needsSnapshot = true;
        authorBonusPercent = Number(design.author_bonus_percent);
      } else {
        warnings.push({
          code: "DESIGN_NOT_ORDERABLE",
          message: "Дизайн зараз не можна замовити",
          position
        });
      }

      if (version && design.base_product_id === product.id) {
        warnings.push(...(await dpiWarningsForDesign(admin, design, version, position)));
      }
    }

    if (item.personalizationListId) {
      const { data: listData, error: listError } = await admin
        .from("personalization_lists")
        .select("id,user_id,row_count,status")
        .eq("id", item.personalizationListId)
        .maybeSingle();
      if (listError) {
        console.error("Failed to load personalization list for quote", listError);
        throw new AppError(500, "INTERNAL_ERROR", "Failed to calculate quote");
      }
      const reason = personalizationMismatch(
        item,
        (listData as unknown as OrderListRow | null) ?? null,
        options.userId ?? null,
        (version?.canvas as { objects?: never[] } | undefined) ?? null
      );
      if (reason) {
        warnings.push({ code: "PERSONALIZATION_MISMATCH", message: reason, position });
      }
    }

    lines.push({
      position,
      productId: product.id,
      variantId: variant.id,
      designId: design?.id ?? null,
      quantity,
      ...amounts,
      isSample,
      stockAvailable,
      warnings,
      productName: product.name,
      variantName: `${variant.color_name} / ${variant.size}`,
      authorBonusPercent,
      designVersionId:
        design?.status === "published" ? design.current_version_id : null,
      designAuthorId: design?.author_id ?? null,
      needsSnapshot,
      personalizationListId: item.personalizationListId ?? null,
      personalizationTextElementId: item.personalizationTextElementId ?? null,
      snapshotSource:
        needsSnapshot && design
          ? {
              canvas: design.canvas,
              printAreaId: design.print_area_id,
              rightsConfirmedAt: design.rights_confirmed_at,
              rightsDocumentVersion: design.rights_document_version
            }
          : null
    });
  }

  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineSubtotalMinor, 0);
  const discountMinor = lines.reduce((sum, line) => sum + line.lineDiscountMinor, 0);

  let deliveryMinor = 0;
  let estimatedDeliveryDate: string | null = null;
  let arrivesBeforeNewYear: boolean | null = null;
  if (options.delivery) {
    const delivery = deliveryQuote(
      options.delivery.cityId,
      options.delivery.warehouseId,
      now
    );
    if (!delivery) {
      throw new AppError(422, "VALIDATION_ERROR", "Невідоме відділення доставки", [
        { field: "delivery.warehouseId", message: "unknown warehouse for city" }
      ]);
    }
    deliveryMinor = delivery.deliveryMinor;
    estimatedDeliveryDate = delivery.estimatedDeliveryDate;
    arrivesBeforeNewYear = delivery.arrivesBeforeNewYear;
  }

  return {
    quote: {
      currency: "UAH",
      lines: lines.map((line) => ({
        position: line.position,
        productId: line.productId,
        variantId: line.variantId,
        designId: line.designId,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        discountPercent: line.discountPercent,
        lineSubtotalMinor: line.lineSubtotalMinor,
        lineDiscountMinor: line.lineDiscountMinor,
        lineTotalMinor: line.lineTotalMinor,
        isSample: line.isSample,
        stockAvailable: line.stockAvailable,
        warnings: line.warnings
      })),
      subtotalMinor,
      discountMinor,
      discountEndsAt,
      deliveryMinor,
      estimatedDeliveryDate,
      arrivesBeforeNewYear,
      totalMinor: subtotalMinor - discountMinor + deliveryMinor,
      warnings: lines.flatMap((line) => line.warnings)
    },
    lines
  };
}
