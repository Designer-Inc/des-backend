import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { quoteCart, type CartItemInput } from "../lib/cart";
import { getBearerToken } from "../lib/bearer";
import { AppError } from "../lib/errors";
import { adminClient, anonClient } from "../lib/supabase";
import { loadUserProfile } from "../lib/user";
import { parseJson } from "../lib/validation";

const cartItemSchema = z.object({
  productId: z.guid(),
  variantId: z.guid(),
  designId: z.guid().nullish(),
  quantity: z.number().int().min(1).max(500),
  isSample: z.boolean().optional(),
  personalizationListId: z.guid().nullish(),
  personalizationTextElementId: z.string().max(100).nullish()
});

const quoteSchema = z.object({
  items: z.array(cartItemSchema).min(1).max(100),
  delivery: z
    .object({
      cityId: z.string().min(1).max(100),
      warehouseId: z.string().min(1).max(100),
      items: z.array(cartItemSchema).max(100).optional()
    })
    .nullish()
});

export const cart = new Hono<AppEnv>();

cart.post("/cart/quote", async (c) => {
  const body = await parseJson(c, quoteSchema);

  let userId: string | null = null;
  const token = getBearerToken(c);
  if (token) {
    const { data, error } = await anonClient(c.env).auth.getUser(token);
    if (error || !data.user) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid or expired access token");
    }
    const user = await loadUserProfile(adminClient(c.env), data.user.id);
    userId = user.id;
  }

  const { quote } = await quoteCart(
    adminClient(c.env),
    body.items as CartItemInput[],
    { userId, delivery: body.delivery ?? null }
  );

  return c.json(quote);
});
