import { describe, expect, it } from "vitest";
import { app } from "../app";

describe("orders require auth", () => {
  it("rejects order creation without a token", async () => {
    const response = await app.request("/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "11111111-1111-4111-8111-111111111111"
      },
      body: JSON.stringify({})
    });
    const body = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(401);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects order history without a token", async () => {
    const response = await app.request("/orders");
    expect(response.status).toBe(401);
  });
});
