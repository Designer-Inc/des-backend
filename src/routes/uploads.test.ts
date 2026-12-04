import { describe, expect, it } from "vitest";
import { app } from "../app";

describe("uploads and designs require auth", () => {
  it("rejects an upload ticket without a token", async () => {
    const response = await app.request("/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "artwork", filename: "a.png", mimeType: "image/png", sizeBytes: 10 })
    });
    expect(response.status).toBe(401);
  });

  it("rejects draft creation without a token", async () => {
    const response = await app.request("/designs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    expect(response.status).toBe(401);
  });
});
