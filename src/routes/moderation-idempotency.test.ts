import { describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

vi.mock("../middleware/auth", async () => {
  const actual = await vi.importActual<typeof import("../middleware/auth")>(
    "../middleware/auth"
  );
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      c.set("user", { id: "moderator-1", role: "moderator" } as Partial<PublicUser>);
      await next();
    }
  };
});

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () => createFakeSupabase({ orders: [] }),
    anonClient: () => ({})
  };
});

const { app } = await import("../app");

const env = {} as never;

describe("order moderation decision", () => {
  it("does not require an Idempotency-Key that the contract omits", async () => {
    const response = await app.request(
      "/moderation/orders/00000000-0000-4000-8000-000000000000/decision",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" })
      },
      env
    );

    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });
});
