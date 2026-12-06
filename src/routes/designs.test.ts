import { describe, expect, it } from "vitest";
import { app } from "../app";

const id = "00000000-0000-4000-8000-000000000000";

function json(method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

describe("design lifecycle access", () => {
  it("rejects anonymous publish", async () => {
    const response = await json("POST", `/designs/${id}/publish`, {
      rightsConfirmed: true,
      rightsDocumentVersion: "2026-11"
    });
    expect(response.status).toBe(401);
  });

  it("rejects anonymous fork", async () => {
    const response = await json("POST", `/designs/${id}/fork`);
    expect(response.status).toBe(401);
  });

  it("rejects anonymous version history", async () => {
    const response = await json("GET", `/designs/${id}/versions`);
    expect(response.status).toBe(401);
  });

  it("rejects anonymous design stats", async () => {
    const response = await json("GET", `/designs/${id}/stats`);
    expect(response.status).toBe(401);
  });

  it("rejects an anonymous report", async () => {
    const response = await json("POST", `/designs/${id}/reports`, { reason: "spam" });
    expect(response.status).toBe(401);
  });
});
