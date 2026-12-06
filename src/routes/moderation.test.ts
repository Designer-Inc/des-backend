import { describe, expect, it } from "vitest";
import { app } from "../app";

const id = "00000000-0000-4000-8000-000000000000";

function call(method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

describe("moderation access", () => {
  it.each([
    ["GET", "/moderation/designs"],
    ["GET", `/moderation/designs/${id}`],
    ["POST", `/moderation/designs/${id}/decision`],
    ["GET", "/moderation/orders"],
    ["POST", `/moderation/orders/${id}/decision`],
    ["GET", "/moderation/reports"],
    ["POST", `/moderation/reports/${id}/resolve`]
  ])("rejects anonymous %s %s", async (method, path) => {
    const response = await call(method, path, method === "POST" ? { action: "approve" } : undefined);
    expect(response.status).toBe(401);
  });
});
