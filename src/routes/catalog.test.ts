import { describe, expect, it, vi } from "vitest";
import { app } from "../app";
import type { Env } from "../env";

const db = vi.hoisted(() => ({ rows: [] as unknown[], count: 0 }));

vi.mock("../lib/supabase", () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    ilike: () => query,
    range: async () => ({ data: db.rows, error: null, count: db.count })
  };

  return {
    adminClient: () => ({ from: () => query }),
    anonClient: () => ({})
  };
});

const env = {} as unknown as Env;

describe("empty catalog", () => {
  it("returns an empty product page instead of an error", async () => {
    const response = await app.request("/products", {}, env);
    const body = (await response.json()) as {
      items: unknown[];
      page: number;
      limit: number;
      total: number;
      hasMore: boolean;
    };

    expect(response.status).toBe(200);
    expect(body).toEqual({ items: [], page: 1, limit: 20, total: 0, hasMore: false });
  });

  it("returns an empty category list", async () => {
    const response = await app.request("/categories", {}, env);
    const body = (await response.json()) as { items: unknown[] };

    expect(response.status).toBe(200);
    expect(body.items).toEqual([]);
  });
});
