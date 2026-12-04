import { describe, expect, it } from "vitest";
import { app } from "../app";

describe("admin orders access", () => {
  it("rejects anonymous admin order list", async () => {
    const response = await app.request("/admin/orders");
    expect(response.status).toBe(401);
  });

  it("rejects anonymous status update", async () => {
    const response = await app.request(
      "/admin/orders/00000000-0000-4000-8000-000000000000/status",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "paid", note: "test" })
      }
    );
    expect(response.status).toBe(401);
  });

  it("rejects anonymous shipment creation", async () => {
    const response = await app.request(
      "/admin/orders/00000000-0000-4000-8000-000000000000/shipment",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientName: "Test",
          recipientPhone: "+380501112233",
          cityId: "city-kyiv",
          warehouseId: "city-kyiv-branch-1"
        })
      }
    );
    expect(response.status).toBe(401);
  });

  it("rejects anonymous shipment read", async () => {
    const response = await app.request(
      "/orders/00000000-0000-4000-8000-000000000000/shipment"
    );
    expect(response.status).toBe(401);
  });

  it("rejects anonymous refund", async () => {
    const response = await app.request(
      "/admin/orders/00000000-0000-4000-8000-000000000000/refund",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Клієнт відмовився" })
      }
    );
    expect(response.status).toBe(401);
  });
});
