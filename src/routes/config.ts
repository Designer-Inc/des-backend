import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicConfig } from "../config/public";
import type { AppEnv } from "../env";
import { newYearOrderDeadline } from "../lib/delivery";
import { activeHolidayDiscount, type DiscountTier, type HolidayDiscount } from "../lib/pricing";
import { adminClient } from "../lib/supabase";

export const config = new Hono<AppEnv>();

/** Live store-wide promotion; /config must not fail because of it, so errors give null. */
async function loadHolidayDiscount(
  admin: () => SupabaseClient,
  now: Date
): Promise<HolidayDiscount | null> {
  try {
    const { data, error } = await admin()
      .from("discount_tiers")
      .select("product_id,min_quantity,discount_percent,is_active,starts_at,ends_at")
      .is("product_id", null)
      .eq("is_active", true);
    if (error) {
      console.error("Failed to load holiday discount", error);
      return null;
    }
    return activeHolidayDiscount((data ?? []) as DiscountTier[], now);
  } catch (error) {
    console.error("Failed to load holiday discount", error);
    return null;
  }
}

config.get("/config", async (c) => {
  const now = new Date();
  return c.json({
    ...publicConfig(c.env.PUBLIC_ASSETS_BASE_URL ?? ""),
    holiday: {
      newYearOrderDeadline: newYearOrderDeadline(now),
      discount: await loadHolidayDiscount(() => adminClient(c.env), now)
    }
  });
});
