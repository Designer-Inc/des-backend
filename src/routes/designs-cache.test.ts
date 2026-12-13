import { describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

const draftId = "11111111-1111-4111-8111-111111111111";
const publishedId = "22222222-2222-4222-8222-222222222222";
const authorId = "33333333-3333-4333-8333-333333333333";

vi.mock("../middleware/auth", async () => {
  const actual = await vi.importActual<typeof import("../middleware/auth")>(
    "../middleware/auth"
  );
  const { AppError } = await import("../lib/errors");
  return {
    ...actual,
    requireAuth: async (
      c: {
        req: { header: (name: string) => string | undefined };
        set: (key: string, value: unknown) => void;
      },
      next: () => Promise<void>
    ) => {
      if (!c.req.header("authorization")) {
        throw new AppError(401, "UNAUTHORIZED", "Missing access token");
      }
      c.set("user", { id: authorId, role: "customer" } as Partial<PublicUser>);
      await next();
    }
  };
});

const tables = vi.hoisted(() => ({
  designs: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      author_id: "33333333-3333-4333-8333-333333333333",
      status: "draft",
      base_product_id: "44444444-4444-4444-8444-444444444444",
      print_area_id: "55555555-5555-4555-8555-555555555555",
      title: "Чернетка",
      description: null,
      tags: [],
      canvas: { objects: [] },
      view_count: 0,
      order_count: 0,
      copies_count: 0,
      author_bonus_percent: "10.00",
      current_version_id: null,
      rejection_reason: null,
      hidden_reason: null,
      rights_confirmed_at: null,
      rights_document_version: null,
      published_at: null,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
      forked_from_id: null,
      deleted_at: null
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      author_id: "33333333-3333-4333-8333-333333333333",
      status: "published",
      base_product_id: "44444444-4444-4444-8444-444444444444",
      print_area_id: "55555555-5555-4555-8555-555555555555",
      title: "Соняшник",
      description: null,
      tags: [],
      canvas: { objects: [] },
      view_count: 0,
      order_count: 0,
      copies_count: 0,
      author_bonus_percent: "10.00",
      current_version_id: "66666666-6666-4666-8666-666666666666",
      rejection_reason: null,
      hidden_reason: null,
      rights_confirmed_at: "2026-12-01T10:00:00Z",
      rights_document_version: "2026-11",
      published_at: "2026-12-01T10:00:00Z",
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
      forked_from_id: null,
      deleted_at: null
    }
  ],
  products: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      name: "T-shirt",
      slug: "t-shirt",
      base_price_minor: 50000,
      currency: "UAH",
      is_active: true
    }
  ],
  users: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      email: "author@example.com",
      full_name: "Автор",
      phone: null,
      role: "customer",
      status: "active",
      locale: "uk",
      avatar_file_id: null,
      created_at: "2026-12-01T10:00:00Z"
    }
  ]
}));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => createFakeSupabase(tables),
    anonClient: () => ({
      auth: {
        getUser: async (token: string) =>
          token === "author-token"
            ? { data: { user: { id: authorId } }, error: null }
            : { data: { user: null }, error: { message: "invalid token" } }
      }
    })
  };
});

const { app } = await import("../app");

const env = {} as never;

function get(path: string, token?: string) {
  return app.request(
    path,
    token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    env
  );
}

describe("design response caching", () => {
  it("keeps published designs publicly cacheable", async () => {
    const response = await get(`/designs/${publishedId}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=60, stale-while-revalidate=300"
    );
  });

  it("marks the owner's draft view as private", async () => {
    const response = await get(`/designs/${draftId}`, "author-token");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks the author's design list as private", async () => {
    const response = await get("/designs/mine", "author-token");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
