import { describe, expect, it } from "vitest";
import { decodeLiqPayData, liqpaySignature } from "./liqpay";

describe("LiqPay signature", () => {
  it("matches the documented sha1 formula", async () => {
    const data = "eyJvcmRlcl9pZCI6InRlc3QifQ==";
    const key = "sandbox-private-key";
    // openssl dgst -sha1 -binary | base64 for the same input.
    const expected = "6uz0sUf45KRJdQe7Kh2lAbc7RoE=";

    expect(await liqpaySignature(data, key)).toBe(expected);
  });
});

describe("LiqPay callback", () => {
  function encode(value: unknown): string {
    return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  }

  it("normalizes a successful payment", () => {
    const data = encode({
      payment_id: 123,
      order_id: "DZ-20261204-AAAA",
      status: "success",
      amount: 630.5,
      transaction_id: 99
    });

    expect(decodeLiqPayData(data)).toEqual({
      paymentId: "123",
      orderId: "DZ-20261204-AAAA",
      status: "success",
      amountMinor: 63050,
      eventId: "123:success:99"
    });
  });

  it("maps failure to failed and rejects unknown statuses", () => {
    const failed = encode({
      payment_id: 1,
      order_id: "DZ-1",
      status: "failure",
      amount: 10
    });
    expect(decodeLiqPayData(failed).status).toBe("failed");

    const unknown = encode({
      payment_id: 1,
      order_id: "DZ-1",
      status: "processing",
      amount: 10
    });
    expect(() => decodeLiqPayData(unknown)).toThrow("Unsupported");
  });
});
