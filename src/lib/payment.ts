import type { Env } from "../env";

export interface CreatedPayment {
  paymentId: string;
  paymentUrl: string;
}

/**
 * Demo payment provider (STUBS.md): returns the hosted dev page where the
 * tester presses Success or Fail.
 *
 * shortcut: LiqPay is replaced by this local page until sandbox keys and the
 * data/signature adapter exist; swap the body for the real provider then.
 */
export function createPayment(env: Env): CreatedPayment {
  const paymentId = crypto.randomUUID();
  const origin = (env.APP_ORIGIN || "http://localhost:5173").replace(/\/$/, "");

  return {
    paymentId,
    paymentUrl: `${origin}/dev/payment/${paymentId}`
  };
}
