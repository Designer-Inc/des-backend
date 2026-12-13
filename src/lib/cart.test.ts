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
