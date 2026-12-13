import { describe, expect, it, vi } from "vitest";

const ownerId = "11111111-1111-4111-8111-111111111111";

const tables = vi.hoisted(() => ({
  files: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      owner_id: "11111111-1111-4111-8111-111111111111",
      kind: "print_file",
      status: "ready",
      visibility: "private",
      original_name: "print.png",
      mime_type: "image/png",
      size_bytes: 2,
      width_px: null,
      height_px: null,
      dpi: null,
      checksum_sha256: null,
      metadata: { dataBase64: "aGk=" },
      locked_at: null,
      created_at: "2026-12-01T10:00:00Z"
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      owner_id: "11111111-1111-4111-8111-111111111111",
      kind: "artwork",
      status: "ready",
      visibility: "public",
      original_name: "art.png",
      mime_type: "image/png",
      size_bytes: 2,
      width_px: null,
      height_px: null,
      dpi: null,
      checksum_sha256: null,
      metadata: { dataBase64: "aGk=" },
      locked_at: null,
      created_at: "2026-12-01T10:00:00Z"
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      owner_id: "11111111-1111-4111-8111-111111111111",
      kind: "artwork",
      status: "ready",
      visibility: "public",
      original_name: "Соняшник\n.png",
      mime_type: "image/png",
      size_bytes: 2,
      width_px: null,
      height_px: null,
      dpi: null,
      checksum_sha256: null,
      metadata: { dataBase64: "aGk=" },
      locked_at: null,
      created_at: "2026-12-01T10:00:00Z"
    }
  ],
  users: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      email: "owner@example.com",
      full_name: "Власник",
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
          token === "owner-token"
            ? { data: { user: { id: ownerId } }, error: null }
            : { data: { user: null }, error: { message: "invalid token" } }
      }
    })
  };
});

const { app } = await import("../app");

const env = {} as never;

function get(fileId: string, token?: string) {
  return app.request(
    `/files/${fileId}`,
    token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    env
  );
}

describe("file response caching", () => {
  it("keeps public artwork cacheable", async () => {
    const response = await get("33333333-3333-4333-8333-333333333333");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("does not store private files in the browser cache", async () => {
    const response = await get("22222222-2222-4222-8222-222222222222", "owner-token");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("hides private files from anonymous readers", async () => {
    const response = await get("22222222-2222-4222-8222-222222222222");
    expect(response.status).toBe(404);
  });

  it("sends a Unicode filename as an ASCII-safe RFC 5987 header", async () => {
    const response = await get("44444444-4444-4444-8444-444444444444");
    expect(response.status).toBe(200);
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toMatch(/^[\x20-\x7e]+$/);
    expect(disposition).not.toContain("\n");
  });
});
