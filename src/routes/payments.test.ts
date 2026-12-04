import { describe, expect, it } from "vitest";
import { app } from "../app";
import type { Env } from "../env";

const env = { DEMO_MODE: "false" } as unknown as Env;

describe("payment routes", () => {
  it("requires auth to create a payment", async () => {
    const response = await app.request(
      "/orders/00000000-0000-4000-8000-000000000000/payment",
      { method: "POST" },
      env
    );
    expect(response.status).toBe(401);
  });

  it("requires auth to read a payment status", async () => {
    const response = await app.request(
      "/payments/00000000-0000-4000-8000-000000000000",
      {},
      env
    );
    expect(response.status).toBe(401);
  });

  it("hides the demo completion endpoint outside DEMO_MODE", async () => {
    const response = await app.request(
      "/dev/payments/00000000-0000-4000-8000-000000000000/complete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "success" })
      },
      env
    );
    expect(response.status).toBe(404);
  });

  it("rejects a LiqPay form webhook with a bad signature", async () => {
    const response = await app.request(
      "/webhooks/payments/liqpay",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: "e30=", signature: "bad" })
      },
      { LIQPAY_PRIVATE_KEY: "sandbox" } as unknown as Env
    );

    expect(response.status).toBe(401);
  });

  it("rejects an unknown provider", async () => {
    const response = await app.request(
      "/webhooks/payments/paypal",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      },
      env
    );
    expect(response.status).toBe(404);
  });
});
