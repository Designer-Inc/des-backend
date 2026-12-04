export interface DiscountTier {
  product_id: string | null;
  min_quantity: number;
  discount_percent: number | string;
  is_active?: boolean;
}

/**
 * Discount percent for a line. Product-specific tiers win over global ones;
 * an inactive or too-small tier never applies (PRODUCT_SPEC 5.1).
 */
export function pickDiscountPercent(
  tiers: DiscountTier[],
  productId: string,
  quantity: number
): number {
  const active = tiers.filter(
    (tier) => tier.is_active !== false && quantity >= tier.min_quantity
  );
  const own = active.filter((tier) => tier.product_id === productId);
  const pool = own.length > 0 ? own : active.filter((tier) => tier.product_id === null);
  const best = pool.reduce<DiscountTier | null>(
    (top, tier) => (top === null || tier.min_quantity > top.min_quantity ? tier : top),
    null
  );

  return best ? Number(best.discount_percent) : 0;
}

/** Half-up rounding of `amount * percent / 100` without floating point money. */
export function discountMinor(amountMinor: number, percent: number): number {
  const basisPoints = Math.round(percent * 100);
  return Math.floor((amountMinor * basisPoints + 5000) / 10000);
}

export interface LineAmounts {
  unitPriceMinor: number;
  discountPercent: number;
  lineSubtotalMinor: number;
  lineDiscountMinor: number;
  lineTotalMinor: number;
}

export function lineAmounts(
  unitPriceMinor: number,
  quantity: number,
  discountPercent: number,
  isSample = false
): LineAmounts {
  const percent = isSample ? 0 : discountPercent;
  const lineSubtotalMinor = unitPriceMinor * quantity;
  const lineDiscountMinor = discountMinor(lineSubtotalMinor, percent);

  return {
    unitPriceMinor,
    discountPercent: percent,
    lineSubtotalMinor,
    lineDiscountMinor,
    lineTotalMinor: lineSubtotalMinor - lineDiscountMinor
  };
}
