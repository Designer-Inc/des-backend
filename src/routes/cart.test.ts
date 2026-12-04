import { describe, expect, it } from "vitest";
import { app } from "../app";
import type { Env } from "../env";

const env = {
  SUPABASE_URL: "http://localhost:54321",
  SUPABASE_ANON_KEY: "test",
  SUPABASE_SERVICE_ROLE_KEY: "test"
} as unknown as Env;

function post(body: unknown) {
  return app.request("/cart/quote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }, env);
}

describe("POST /cart/quote validation", () => {
  it("rejects an empty cart with the shared error shape", async () => {
    const response = await post({ items: [] });
    const body = (await response.json()) as {
      error: { code: string; requestId: string };
    };

    expect(response.status).toBe(422);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.requestId).toBeTypeOf("string");
  });

  it("rejects a sample with quantity other than 1", async () => {
    const response = await post({
      items: [
        {
          productId: "d0000000-0000-0000-0000-000000000001",
          variantId: "44444444-4444-4444-4444-444444444444",
          quantity: 2,
          isSample: true
        }
      ]
    });
    const body = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(422);
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});
