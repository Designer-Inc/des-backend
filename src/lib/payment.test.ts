import { describe, expect, it } from "vitest";
import type { Env } from "../env";
import { createPayment, paymentProvider } from "./payment";

const input = {
  orderId: "00000000-0000-4000-8000-000000000000",
  orderNumber: "DZ-20261211-ABC",
  amountMinor: 55000,
  currency: "UAH",
  description: "Замовлення"
};

describe("stub payment provider", () => {
  it("returns a hosted demo URL with a UUID payment id", async () => {
    const payment = await createPayment(
      { APP_ORIGIN: "https://designer.example", DEMO_MODE: "true" } as Env,
      input
    );

    expect(payment.paymentId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    expect(payment.provider).toBe("stub");
    expect(payment.paymentUrl).toBe(
      `https://designer.example/dev/payment/${payment.paymentId}`
    );
  });

  it("refuses the dev page outside demo mode", async () => {
    await expect(createPayment({ DEMO_MODE: "false" } as Env, input)).rejects.toMatchObject({
      status: 503
    });
  });

  it("selects liqpay only when configured", () => {
    expect(paymentProvider({} as Env)).toBe("stub");
    expect(paymentProvider({ PAYMENT_PROVIDER: "liqpay" } as Env)).toBe("liqpay");
  });
});
