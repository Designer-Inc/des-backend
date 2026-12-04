import { describe, expect, it } from "vitest";
import { app } from "../app";

describe("account routes require auth", () => {
  it("rejects profile update without a token", async () => {
    const response = await app.request("/users/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Test" })
    });
    expect(response.status).toBe(401);
  });

  it("rejects notifications without a token", async () => {
    const response = await app.request("/notifications");
    expect(response.status).toBe(401);
  });
});

describe("search validation", () => {
  it("rejects an empty query", async () => {
    const response = await app.request("/search");
    expect(response.status).toBe(422);
  });
});
