import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorHandler } from "./errors";
import { parseJson } from "./validation";

const schema = z.object({ count: z.number().int().default(1) });

const app = new Hono();
app.onError(errorHandler as never);
app.post("/required", async (c) => c.json(await parseJson(c, schema)));
app.post("/optional", async (c) => c.json(await parseJson(c, schema, { optional: true })));

const send = (path: string, body?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body })
  });

async function errorOf(response: Response) {
  return ((await response.json()) as { error: { code: string; details?: unknown[] } }).error;
}

describe("parseJson", () => {
  it("returns the parsed body", async () => {
    const response = await send("/required", '{"count":3}');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ count: 3 });
  });

  it("answers 400 for malformed JSON", async () => {
    for (const path of ["/required", "/optional"]) {
      const response = await send(path, "{oops");
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe("VALIDATION_ERROR");
    }
  });

  it("answers 400 for an empty required body", async () => {
    expect((await send("/required")).status).toBe(400);
  });

  it("answers 422 with field details when the schema fails", async () => {
    for (const path of ["/required", "/optional"]) {
      const response = await send(path, '{"count":"many"}');
      expect(response.status).toBe(422);
      const error = await errorOf(response);
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.details).toEqual([expect.objectContaining({ field: "count" })]);
    }
  });

  it("treats an empty or null optional body as {}", async () => {
    for (const body of [undefined, "", "  ", "null"]) {
      const response = await send("/optional", body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ count: 1 });
    }
  });
});
