import type { Context } from "hono";
import type { ZodType } from "zod";
import { AppError } from "./errors";

export interface ParseJsonOptions {
  /** Empty body (or JSON `null`) is treated as `{}` instead of malformed JSON. */
  optional?: boolean;
}

/**
 * Reads and validates a JSON body. Malformed JSON is 400 VALIDATION_ERROR,
 * a body that fails the schema is 422 VALIDATION_ERROR with field details.
 */
export async function parseJson<T>(
  c: Context,
  schema: ZodType<T>,
  options: ParseJsonOptions = {}
): Promise<T> {
  const text = await c.req.text();
  let raw: unknown;

  if (options.optional && text.trim() === "") {
    raw = {};
  } else {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new AppError(400, "VALIDATION_ERROR", "Request body must be valid JSON");
    }
    if (options.optional && raw === null) raw = {};
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Request validation failed",
      result.error.issues.map((issue) => ({
        field: issue.path.map(String).join(".") || undefined,
        message: issue.message
      }))
    );
  }

  return result.data;
}
