import { describe, expect, it } from "vitest";
import { discountMinor, lineAmounts, pickDiscountPercent } from "./pricing";

const tiers = [
  { product_id: null, min_quantity: 10, discount_percent: 5 },
  { product_id: null, min_quantity: 50, discount_percent: 10 },
  { product_id: null, min_quantity: 100, discount_percent: 15 }
];
const productId = "d0000000-0000-0000-0000-000000000001";

describe("discount tiers", () => {
  it("applies the highest reached tier", () => {
    expect(pickDiscountPercent(tiers, productId, 1)).toBe(0);
    expect(pickDiscountPercent(tiers, productId, 10)).toBe(5);
    expect(pickDiscountPercent(tiers, productId, 50)).toBe(10);
    expect(pickDiscountPercent(tiers, productId, 100)).toBe(15);
  });

  it("prefers a product tier over the global one", () => {
    const productTier = {
      product_id: productId,
      min_quantity: 10,
      discount_percent: 7
    };
    expect(pickDiscountPercent([...tiers, productTier], productId, 10)).toBe(7);
  });

  it("ignores inactive tiers", () => {
    expect(
      pickDiscountPercent(
        [{ product_id: null, min_quantity: 10, discount_percent: 5, is_active: false }],
        productId,
        10
      )
    ).toBe(0);
  });
});

describe("line amounts", () => {
  it("rounds the discount half-up", () => {
    // 555 * 5% = 27.75 -> 28
    expect(discountMinor(555, 5)).toBe(28);
  });

  it("never discounts a sample", () => {
    expect(lineAmounts(55000, 1, 0, true)).toEqual({
      unitPriceMinor: 55000,
      discountPercent: 0,
      lineSubtotalMinor: 55000,
      lineDiscountMinor: 0,
      lineTotalMinor: 55000
    });
  });

  it("keeps all money in integer kopecks", () => {
    const line = lineAmounts(55500, 50, 10);
    expect(line.lineSubtotalMinor).toBe(2775000);
    expect(line.lineDiscountMinor).toBe(277500);
    expect(line.lineTotalMinor).toBe(2497500);
  });
});
