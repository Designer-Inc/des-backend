import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../env";
import { AppError } from "./errors";
import { adminClient } from "./supabase";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export interface IdempotentResult {
  status: ContentfulStatusCode;
  body: unknown;
}

/**
 * Stores the first response for an Idempotency-Key and replays it for the same
 * user, endpoint and body. A different body under the same key is a 409
 * (PRODUCT_SPEC 7.4). Keys live for 24 hours.
 */
export async function runIdempotent(
  c: Context<AppEnv>,
  endpoint: string,
  requestBody: unknown,
  handler: () => Promise<IdempotentResult>,
  required = true
): Promise<Response> {
  const key = c.req.header("idempotency-key");
  if (!key) {
    if (!required) {
      const result = await handler();
      return c.json(result.body, result.status);
    }
    throw new AppError(422, "VALIDATION_ERROR", "Заголовок Idempotency-Key обов'язковий", [
      { field: "Idempotency-Key", message: "required" }
    ]);
  }
  if (!UUID.test(key)) {
    throw new AppError(422, "VALIDATION_ERROR", "Idempotency-Key має бути UUID", [
      { field: "Idempotency-Key", message: "must be a UUID" }
    ]);
  }

  const user = c.get("user");
  const admin = adminClient(c.env);
  const requestHash = await sha256Hex(stableStringify(requestBody));

  const { data: existing, error: selectError } = await admin
    .from("idempotency_keys")
    .select("key,user_id,endpoint,request_hash,response_status,response_body,expires_at")
    .eq("key", key)
    .maybeSingle();

  if (selectError) {
    console.error("Failed to read idempotency key", selectError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to process idempotency key");
  }

  if (existing) {
    const row = existing as unknown as {
      user_id: string | null;
      endpoint: string;
      request_hash: string;
      response_status: number | null;
      response_body: unknown;
      expires_at: string;
    };

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await admin.from("idempotency_keys").delete().eq("key", key);
    } else {
      if (
        row.user_id !== user.id ||
        row.endpoint !== endpoint ||
        row.request_hash !== requestHash
      ) {
        throw new AppError(
          409,
          "CONFLICT",
          "Цей Idempotency-Key уже використано з іншим запитом"
        );
      }
      if (row.response_status === null || row.response_body === null) {
        throw new AppError(409, "CONFLICT", "Запит із цим ключем ще виконується");
      }
      return c.json(row.response_body, row.response_status as ContentfulStatusCode);
    }
  }

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const { error: insertError } = await admin.from("idempotency_keys").insert({
    key,
    user_id: user.id,
    endpoint,
    request_hash: requestHash,
    expires_at: expiresAt
  });

  if (insertError) {
    // A concurrent request won the insert; replay its stored response.
    if (insertError.code === "23505") {
      return runIdempotent(c, endpoint, requestBody, async () => {
        throw new AppError(409, "CONFLICT", "Запит із цим ключем ще виконується");
      });
    }
    console.error("Failed to store idempotency key", insertError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to process idempotency key");
  }

  try {
    const result = await handler();
    const { error: updateError } = await admin
      .from("idempotency_keys")
      .update({
        response_status: result.status,
        response_body: result.body as object
      })
      .eq("key", key);

    if (updateError) {
      console.error("Failed to store idempotent response", updateError);
    }

    return c.json(result.body, result.status);
  } catch (error) {
    await admin.from("idempotency_keys").delete().eq("key", key);
    throw error;
  }
}
