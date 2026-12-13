import type { Env } from "../env";
import { toBase64 } from "./base64";
import { AppError } from "./errors";
import { liqpaySignature } from "./liqpay";

// PAYMENT_FAILED statuses: 503 when no provider is configured (documented in
// des-docs TEST_PLAN for the production stub), 502 when the provider answered
// badly or not at all, 422 when a webhook amount does not match the order.
export type PaymentProviderId = "stub" | "liqpay";

export interface PaymentInput {
  orderId: string;
  orderNumber: string;
  amountMinor: number;
  currency: string;
  description: string;
}

export interface CreatedPayment {
  paymentId: string;
  provider: PaymentProviderId;
  paymentUrl: string;
  transactionId: string | null;
}

export interface RefundablePayment {
  provider: string;
  provider_transaction_id: string | null;
  amount_minor: number;
  currency: string;
}

export function paymentProvider(env: Env): PaymentProviderId {
  return env.PAYMENT_PROVIDER === "liqpay" ? "liqpay" : "stub";
}

function origin(env: Env): string {
  return (env.APP_ORIGIN || "http://localhost:5173").replace(/\/$/, "");
}

function liqpayConfig(env: Env): { publicKey: string; privateKey: string } {
  if (!env.LIQPAY_PUBLIC_KEY || !env.LIQPAY_PRIVATE_KEY) {
    throw new AppError(503, "PAYMENT_FAILED", "LiqPay не налаштований");
  }
  return { publicKey: env.LIQPAY_PUBLIC_KEY, privateKey: env.LIQPAY_PRIVATE_KEY };
}

async function liqpayRequest(
  env: Env,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { publicKey, privateKey } = liqpayConfig(env);
  const data = toBase64(
    new TextEncoder().encode(JSON.stringify({ version: 3, public_key: publicKey, ...payload }))
  );
  const signature = await liqpaySignature(data, privateKey);
  const response = await fetch("https://www.liqpay.ua/api/request", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ data, signature })
  });
  if (!response.ok) {
    throw new AppError(502, "PAYMENT_FAILED", "LiqPay не відповів");
  }
  return (await response.json()) as Record<string, unknown>;
}

/**
 * Створює платіж. Stub дає dev-сторінку лише в демо-режимі; production без
 * налаштованого провайдера отримує 503, а не посилання на закритий endpoint.
 */
export async function createPayment(env: Env, input: PaymentInput): Promise<CreatedPayment> {
  const provider = paymentProvider(env);
  const paymentId = crypto.randomUUID();

  if (provider === "stub") {
    if (env.DEMO_MODE !== "true") {
      throw new AppError(
        503,
        "PAYMENT_FAILED",
        "Платіжний провайдер не налаштований. Зверніться до підтримки."
      );
    }
    return {
      paymentId,
      provider,
      paymentUrl: `${origin(env)}/dev/payment/${paymentId}`,
      transactionId: `stub-${paymentId}`
    };
  }

  const body = await liqpayRequest(env, {
    action: "pay",
    amount: (input.amountMinor / 100).toFixed(2),
    currency: input.currency,
    description: input.description,
    order_id: input.orderNumber,
    result_url: `${origin(env)}/account/orders/${input.orderId}`,
    server_url: `${origin(env)}/api/webhooks/payments/liqpay`
  });

  const data = typeof body.data === "string"
    ? (JSON.parse(new TextDecoder().decode(
        Uint8Array.from(atob(body.data), (char) => char.charCodeAt(0))
      )) as Record<string, unknown>)
    : {};
  const paymentUrl =
    (typeof body.href === "string" && body.href) ||
    (typeof data.href === "string" && data.href) ||
    (typeof body.checkout_url === "string" && body.checkout_url);
  if (!paymentUrl) {
    throw new AppError(502, "PAYMENT_FAILED", "LiqPay не повернув посилання на оплату");
  }

  // LiqPay refund приймає той самий order_id, який ми передали в pay.
  return { paymentId, provider, paymentUrl, transactionId: input.orderNumber };
}

/** Повернення коштів. Stub нічого не робить, LiqPay викликає action=refund. */
export async function refundPayment(env: Env, payment: RefundablePayment): Promise<void> {
  if (paymentProvider(env) === "stub") return;

  const body = await liqpayRequest(env, {
    action: "refund",
    amount: (payment.amount_minor / 100).toFixed(2),
    currency: payment.currency,
    order_id: payment.provider_transaction_id ?? ""
  });
  if (body.result !== "ok" && body.status !== "success") {
    throw new AppError(502, "PAYMENT_FAILED", "LiqPay не підтвердив повернення");
  }
}
