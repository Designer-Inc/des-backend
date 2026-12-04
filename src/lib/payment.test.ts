import { describe, expect, it } from "vitest";
import { createPayment } from "./payment";
import type { Env } from "../env";

describe("stub payment provider", () => {
  it("returns a hosted demo URL with a UUID payment id", () => {
    const payment = createPayment({ APP_ORIGIN: "https://designer.example" } as Env);

    expect(payment.paymentId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    expect(payment.paymentUrl).toBe(
      `https://designer.example/dev/payment/${payment.paymentId}`
    );
  });
});
