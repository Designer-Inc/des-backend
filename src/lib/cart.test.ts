import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFakeSupabase, type Tables } from "../test/fake-supabase";
import { quoteCart } from "./cart";

const PRODUCT = "11111111-1111-4111-8111-111111111111";
const VARIANT = "22222222-2222-4222-8222-222222222222";

function tables(): Tables {
  return {
    products: [
      { id: PRODUCT, name: "Футболка", base_price_minor: 50000, currency: "UAH", is_active: true }
    ],
    product_variants: [
      {
        id: VARIANT,
        product_id: PRODUCT,
        color_name: "Чорний",
        size: "M",
        price_delta_minor: 0,
        stock_quantity: 100,
        is_active: true
      }
    ],
    discount_tiers: []
  };
}

const items = [{ productId: PRODUCT, variantId: VARIANT, quantity: 1 }];
const admin = () => createFakeSupabase(tables()) as unknown as SupabaseClient;

describe("quoteCart delivery estimate", () => {
  it("is null when no delivery point is chosen", async () => {
    const { quote } = await quoteCart(admin(), items, { userId: null });
    expect(quote.estimatedDeliveryDate).toBeNull();
    expect(quote.arrivesBeforeNewYear).toBeNull();
    expect(quote.deliveryMinor).toBe(0);
  });

  it("adds the delivery date and holiday flag for a chosen point", async () => {
    const { quote } = await quoteCart(admin(), items, {
      userId: null,
      delivery: { cityId: "city-kyiv", warehouseId: "city-kyiv-branch-1" },
      now: new Date("2026-12-13T10:00:00Z")
    });
    expect(quote).toMatchObject({
      deliveryMinor: 8000,
      estimatedDeliveryDate: "2026-12-18",
      arrivesBeforeNewYear: true,
      totalMinor: 58000
    });
  });
});

describe("quoteCart holiday discount", () => {
  const holiday = {
    product_id: null,
    min_quantity: 1,
    discount_percent: 10,
    is_active: true,
    starts_at: "2026-12-14T22:00:00+00:00",
    ends_at: "2027-01-07T21:59:59+00:00"
  };
  const withHoliday = () => {
    const data = tables();
    data.discount_tiers = [
      { product_id: null, min_quantity: 10, discount_percent: 5, is_active: true },
      { product_id: null, min_quantity: 50, discount_percent: 10, is_active: true },
      holiday
    ];
    return createFakeSupabase(data) as unknown as SupabaseClient;
  };

  it("applies the holiday tier and reports when it ends", async () => {
    const { quote } = await quoteCart(withHoliday(), items, {
      userId: null,
      now: new Date("2026-12-20T10:00:00Z")
    });
    expect(quote).toMatchObject({
      subtotalMinor: 50000,
      discountMinor: 5000,
      discountEndsAt: "2027-01-07T21:59:59.000Z",
      totalMinor: 45000
    });
    expect(quote.lines[0]!.discountPercent).toBe(10);
  });

  it("drops the holiday tier after it ends", async () => {
    const { quote } = await quoteCart(withHoliday(), items, {
      userId: null,
      now: new Date("2027-01-08T10:00:00Z")
    });
    expect(quote).toMatchObject({ discountMinor: 0, discountEndsAt: null, totalMinor: 50000 });
  });

  it("keeps a permanent tier without an end date when it is as big", async () => {
    const { quote } = await quoteCart(
      withHoliday(),
      [{ productId: PRODUCT, variantId: VARIANT, quantity: 50 }],
      { userId: null, now: new Date("2026-12-20T10:00:00Z") }
    );
    expect(quote.lines[0]!.discountPercent).toBe(10);
    expect(quote.discountEndsAt).toBeNull();
  });

  it("gives no discount and no end date to a sample", async () => {
    const { quote } = await quoteCart(
      withHoliday(),
      [{ productId: PRODUCT, variantId: VARIANT, quantity: 1, isSample: true }],
      { userId: null, now: new Date("2026-12-20T10:00:00Z") }
    );
    expect(quote).toMatchObject({ discountMinor: 0, discountEndsAt: null });
  });
});
