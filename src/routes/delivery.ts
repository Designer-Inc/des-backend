import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { AppError } from "../lib/errors";
import {
  DELIVERY_CITIES,
  DELIVERY_METHODS,
  DELIVERY_WAREHOUSES,
  deliveryQuote
} from "../lib/delivery";
import { parseJson } from "../lib/validation";

const citiesQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20)
});

const warehousesQuery = z.object({
  cityId: z.string().min(1).max(100),
  q: z.string().trim().max(100).optional(),
  type: z.enum(["branch", "parcel_locker"]).optional()
});

const quoteSchema = z.object({
  cityId: z.string().min(1).max(100),
  warehouseId: z.string().min(1).max(100),
  items: z
    .array(
      z.object({
        productId: z.guid(),
        variantId: z.guid(),
        quantity: z.number().int().min(1).max(500)
      })
    )
    .max(100)
    .optional()
});

export const delivery = new Hono<AppEnv>();

delivery.get("/delivery/methods", (c) => {
  c.header("Cache-Control", "public, max-age=86400");
  return c.json({ items: DELIVERY_METHODS.map((method) => ({ ...method, currency: "UAH" })) });
});

delivery.get("/delivery/cities", (c) => {
  c.header("Cache-Control", "public, max-age=86400");
  const parsed = citiesQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid city query");
  }

  const { q, limit } = parsed.data;
  const needle = q?.toLocaleLowerCase("uk");
  const items = DELIVERY_CITIES.filter(
    (city) =>
      !needle ||
      city.name.toLocaleLowerCase("uk").includes(needle) ||
      city.area?.toLocaleLowerCase("uk").includes(needle)
  ).slice(0, limit);

  return c.json({ items });
});

delivery.get("/delivery/warehouses", (c) => {
  c.header("Cache-Control", "public, max-age=86400");
  const parsed = warehousesQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid warehouse query");
  }

  const { cityId, q, type } = parsed.data;
  const needle = q?.toLocaleLowerCase("uk");
  const items = DELIVERY_WAREHOUSES.filter(
    (warehouse) =>
      warehouse.cityId === cityId &&
      (!type || warehouse.type === type) &&
      (!needle ||
        warehouse.name.toLocaleLowerCase("uk").includes(needle) ||
        warehouse.address.toLocaleLowerCase("uk").includes(needle))
  );

  return c.json({ items });
});

delivery.post("/delivery/quote", async (c) => {
  const body = await parseJson(c, quoteSchema);
  const quote = deliveryQuote(body.cityId, body.warehouseId);

  if (!quote) {
    throw new AppError(422, "VALIDATION_ERROR", "Невідоме місто або пункт доставки", [
      { field: "warehouseId", message: "unknown delivery point for city" }
    ]);
  }

  return c.json(quote);
});
