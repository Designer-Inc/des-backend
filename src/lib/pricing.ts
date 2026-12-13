export interface DiscountTier {
  product_id: string | null;
  min_quantity: number;
  discount_percent: number | string;
  is_active?: boolean;
  /** Optional promotion window; a tier without dates is permanent. */
  starts_at?: string | null;
  ends_at?: string | null;
}

export interface PickedDiscount {
  percent: number;
  /** End of the promotion that gave this percent; null for a permanent tier. */
  endsAt: string | null;
}

const isScheduled = (tier: DiscountTier) => Boolean(tier.starts_at || tier.ends_at);

/** Tier is switched on and `now` is inside its window (ends_at inclusive). */
export function isTierLive(
  tier: Pick<DiscountTier, "is_active" | "starts_at" | "ends_at">,
  now: Date = new Date()
): boolean {
  if (tier.is_active === false) return false;
  const time = now.getTime();
  if (tier.starts_at && Date.parse(tier.starts_at) > time) return false;
  if (tier.ends_at && Date.parse(tier.ends_at) < time) return false;
  return true;
}

/**
 * Discount for a line (PRODUCT_SPEC 5.1). Permanent tiers keep the old rule:
 * product-specific tiers win over global ones, then the highest reached
 * min_quantity. Time-boxed promotion tiers (starts_at/ends_at) of the product
 * or global scope compete by percent with that result, so a promotion only
 * ever raises the discount; on a tie the permanent tier wins.
 */
export function pickDiscount(
  tiers: DiscountTier[],
  productId: string,
  quantity: number,
  now: Date = new Date()
): PickedDiscount {
  const qualifying = tiers.filter(
    (tier) =>
      isTierLive(tier, now) &&
      quantity >= tier.min_quantity &&
      (tier.product_id === null || tier.product_id === productId)
  );

  const permanent = qualifying.filter((tier) => !isScheduled(tier));
  const own = permanent.filter((tier) => tier.product_id === productId);
  const pool = own.length > 0 ? own : permanent.filter((tier) => tier.product_id === null);
  const best = pool.reduce<DiscountTier | null>(
    (top, tier) => (top === null || tier.min_quantity > top.min_quantity ? tier : top),
    null
  );
  let picked: PickedDiscount = { percent: best ? Number(best.discount_percent) : 0, endsAt: null };

  for (const promo of qualifying.filter(isScheduled)) {
    const percent = Number(promo.discount_percent);
    if (percent > picked.percent) {
      picked = { percent, endsAt: promo.ends_at ? new Date(promo.ends_at).toISOString() : null };
    }
  }
  return picked;
}

export function pickDiscountPercent(
  tiers: DiscountTier[],
  productId: string,
  quantity: number,
  now: Date = new Date()
): number {
  return pickDiscount(tiers, productId, quantity, now).percent;
}

export interface HolidayDiscount {
  percent: number;
  /** ISO end of the promotion. */
  endsAt: string;
}

/**
 * Store-wide promotion for GET /config: the live global tier with an end date
 * that applies to a single item (min_quantity <= 1), highest percent first.
 */
export function activeHolidayDiscount(
  tiers: DiscountTier[],
  now: Date = new Date()
): HolidayDiscount | null {
  let best: HolidayDiscount | null = null;
  for (const tier of tiers) {
    if (tier.product_id !== null || !tier.ends_at || tier.min_quantity > 1) continue;
    if (!isTierLive(tier, now)) continue;
    const percent = Number(tier.discount_percent);
    if (percent > 0 && (best === null || percent > best.percent)) {
      best = { percent, endsAt: new Date(tier.ends_at).toISOString() };
    }
  }
  return best;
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
