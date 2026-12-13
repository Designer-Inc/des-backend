import { describe, expect, it } from "vitest";
import { mapProductDetail, type ProductDetailRow } from "./catalog";

const row = {
  id: "p1",
  name: "Футболка",
  slug: "tee",
  description: null,
  base_price_minor: 50000,
  currency: "UAH",
  production_method: "dtg",
  fabric_type: null,
  is_active: true,
  category: null,
  images: [],
  is_customizable: true,
  variants: [],
  print_areas: [],
  discount_tiers: [
    { id: "t10", min_quantity: 10, discount_percent: 7, is_active: true },
    {
      id: "t5",
      min_quantity: 5,
      discount_percent: 12,
      is_active: true,
      starts_at: "2026-12-14T22:00:00+00:00",
      ends_at: "2027-01-07T21:59:59+00:00"
    },
    { id: "off", min_quantity: 50, discount_percent: 15, is_active: false }
  ]
} as unknown as ProductDetailRow;

describe("product discount tiers", () => {
  it("shows live tiers with their end date to buyers", () => {
    const detail = mapProductDetail(row, {
      includeInactive: false,
      now: new Date("2026-12-20T10:00:00Z")
    });
    expect(detail.discountTiers).toEqual([
      { id: "t10", minQuantity: 10, discountPercent: 7, isActive: true, endsAt: null },
      {
        id: "t5",
        minQuantity: 5,
        discountPercent: 12,
        isActive: true,
        endsAt: "2027-01-07T21:59:59.000Z"
      }
    ]);
  });

  it("hides an expired promotion from buyers", () => {
    const detail = mapProductDetail(row, {
      includeInactive: false,
      now: new Date("2027-01-08T00:00:00Z")
    });
    expect(detail.discountTiers.map((tier) => tier.id)).toEqual(["t10"]);
  });

  it("keeps every tier for the admin editor", () => {
    const detail = mapProductDetail(row, {
      includeInactive: true,
      now: new Date("2027-01-08T00:00:00Z")
    });
    expect(detail.discountTiers.map((tier) => tier.id)).toEqual(["t10", "t5", "off"]);
  });
});
