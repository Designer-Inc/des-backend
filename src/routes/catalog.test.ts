import { describe, expect, it, vi } from "vitest";
import { app } from "../app";
import type { Env } from "../env";

const db = vi.hoisted(() => ({ rows: [] as unknown[], count: 0, filters: [] as string[] }));

vi.mock("../lib/supabase", () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    ilike: () => query,
    or: (filter: string) => {
      db.filters.push(filter);
      return query;
    },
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
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=60, stale-while-revalidate=300"
    );
    expect(response.headers.get("etag")).toBeTruthy();
  });

  it("returns an empty category list", async () => {
    const response = await app.request("/categories", {}, env);
    const body = (await response.json()) as { items: unknown[] };

    expect(response.status).toBe(200);
    expect(body.items).toEqual([]);
  });
});

describe("product search", () => {
  it("matches Ukrainian word forms against name, description and category", async () => {
    db.filters = [];
    const response = await app.request(`/products?q=${encodeURIComponent("худі")}`, {}, env);

    expect(response.status).toBe(200);
    expect(db.filters[0]).toBe("name.ilike.%худі%,name.ilike.%худ%");
    expect(db.filters[1]).toBe(
      "name.ilike.%худі%,description.ilike.%худі%,name.ilike.%худ%,description.ilike.%худ%"
    );
  });

  it("returns an empty page for a query of punctuation only", async () => {
    db.filters = [];
    const response = await app.request(`/products?q=${encodeURIComponent("%,()")}`, {}, env);
    const body = (await response.json()) as { total: number };

    expect(response.status).toBe(200);
    expect(body.total).toBe(0);
    expect(db.filters).toEqual([]);
  });
});
