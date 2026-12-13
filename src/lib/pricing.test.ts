import { describe, expect, it } from "vitest";
import { discountMinor, lineAmounts, pickDiscount, pickDiscountPercent } from "./pricing";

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

  it("switches tiers exactly at 10 and 50 pieces", () => {
    expect(pickDiscountPercent(tiers, productId, 9)).toBe(0);
    expect(pickDiscountPercent(tiers, productId, 10)).toBe(5);
    expect(pickDiscountPercent(tiers, productId, 11)).toBe(5);
    expect(pickDiscountPercent(tiers, productId, 49)).toBe(5);
    expect(pickDiscountPercent(tiers, productId, 50)).toBe(10);
    expect(pickDiscountPercent(tiers, productId, 51)).toBe(10);
  });

  it("recalculates the line when quantity crosses a boundary", () => {
    // 450.00 UAH per piece: 9 pcs no discount, 10 pcs -5 %, 49 pcs -5 %, 50 pcs -10 %.
    const unit = 45000;
    const at = (quantity: number) =>
      lineAmounts(unit, quantity, pickDiscountPercent(tiers, productId, quantity));
    expect(at(9).lineTotalMinor).toBe(405000);
    expect(at(10).lineTotalMinor).toBe(427500);
    expect(at(49).lineTotalMinor).toBe(2094750);
    expect(at(50).lineTotalMinor).toBe(2025000);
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

describe("time-boxed holiday tier", () => {
  const holiday = {
    product_id: null,
    min_quantity: 1,
    discount_percent: "10.00",
    starts_at: "2026-12-14T22:00:00+00:00",
    ends_at: "2027-01-07T21:59:59+00:00"
  };
  const all = [...tiers, holiday];
  const during = new Date("2026-12-20T10:00:00Z");
  const before = new Date("2026-12-14T21:59:59Z");
  const after = new Date("2027-01-07T22:00:00Z");

  it("applies to any quantity while the window is open", () => {
    expect(pickDiscount(all, productId, 1, during)).toEqual({
      percent: 10,
      endsAt: "2027-01-07T21:59:59.000Z"
    });
    expect(pickDiscountPercent(all, productId, 9, during)).toBe(10);
  });

  it("is ignored before it starts and after it ends", () => {
    expect(pickDiscount(all, productId, 1, before)).toEqual({ percent: 0, endsAt: null });
    expect(pickDiscount(all, productId, 1, after)).toEqual({ percent: 0, endsAt: null });
    expect(pickDiscountPercent(all, productId, 10, after)).toBe(5);
  });

  it("includes the last second of the window", () => {
    expect(pickDiscountPercent(all, productId, 1, new Date("2027-01-07T21:59:59Z"))).toBe(10);
  });

  it("never lowers a bigger quantity discount", () => {
    // 10+ is 5%: the holiday 10% wins. 50+ ties at 10%: the permanent tier wins.
    expect(pickDiscount(all, productId, 10, during)).toMatchObject({ percent: 10 });
    expect(pickDiscount(all, productId, 50, during)).toEqual({ percent: 10, endsAt: null });
    expect(pickDiscount(all, productId, 100, during)).toEqual({ percent: 15, endsAt: null });
  });

  it("also raises a product-specific scale, which still beats the global one", () => {
    const own = { product_id: productId, min_quantity: 10, discount_percent: 3 };
    expect(pickDiscountPercent([...tiers, own], productId, 100, after)).toBe(3);
    expect(pickDiscountPercent([...tiers, own, holiday], productId, 100, during)).toBe(10);
    const ownBig = { product_id: productId, min_quantity: 10, discount_percent: 20 };
    expect(pickDiscount([...all, ownBig], productId, 10, during)).toEqual({ percent: 20, endsAt: null });
  });

  it("ignores an inactive promotion and other products' promotions", () => {
    expect(pickDiscountPercent([{ ...holiday, is_active: false }], productId, 1, during)).toBe(0);
    expect(pickDiscountPercent([{ ...holiday, product_id: "other" }], productId, 1, during)).toBe(0);
  });

  it("rounds the holiday discount to whole kopecks", () => {
    // 3 x 333.33 UAH = 999.99; 10% = 99.999 -> 100.00 UAH.
    const line = lineAmounts(33333, 3, pickDiscountPercent(all, productId, 3, during));
    expect(line).toEqual({
      unitPriceMinor: 33333,
      discountPercent: 10,
      lineSubtotalMinor: 99999,
      lineDiscountMinor: 10000,
      lineTotalMinor: 89999
    });
    // 1 x 0.05 UAH: 10% = 0.5 kopeck -> rounds half up to 1.
    expect(lineAmounts(5, 1, 10).lineDiscountMinor).toBe(1);
  });
});
