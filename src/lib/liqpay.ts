export interface LiqPayCallback {
  paymentId: string;
  orderId: string;
  status: "success" | "failed";
  amountMinor: number;
  eventId: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** LiqPay signature = base64(sha1(private_key + data + private_key)). */
export async function liqpaySignature(
  data: string,
  privateKey: string
): Promise<string> {
  const payload = new TextEncoder().encode(`${privateKey}${data}${privateKey}`);
  const digest = await crypto.subtle.digest("SHA-1", payload);
  return toBase64(new Uint8Array(digest));
}

export function decodeLiqPayData(data: string): LiqPayCallback {
  const json = new TextDecoder().decode(
    Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
  );
  const body = JSON.parse(json) as {
    payment_id?: number | string;
    order_id?: string;
    status?: string;
    amount?: number | string;
    transaction_id?: number | string;
  };

  if (!body.payment_id || !body.order_id || !body.status || body.amount === undefined) {
    throw new Error("LiqPay callback is missing required fields");
  }

  const status =
    body.status === "success"
      ? "success"
      : ["failure", "error"].includes(body.status)
        ? "failed"
        : null;
  if (!status) throw new Error(`Unsupported LiqPay status: ${body.status}`);

  return {
    paymentId: String(body.payment_id),
    orderId: body.order_id,
    status,
    amountMinor: Math.round(Number(body.amount) * 100),
    eventId: `${body.payment_id}:${body.status}:${body.transaction_id ?? ""}`
  };
}
