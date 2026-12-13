import { Hono } from "hono";
import { publicConfig } from "../config/public";
import type { AppEnv } from "../env";
import { newYearOrderDeadline } from "../lib/delivery";

export const config = new Hono<AppEnv>();

config.get("/config", (c) => {
  return c.json({
    ...publicConfig(c.env.PUBLIC_ASSETS_BASE_URL ?? ""),
    holiday: { newYearOrderDeadline: newYearOrderDeadline(new Date()) }
  });
});
