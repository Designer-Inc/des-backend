import { describe, expect, it } from "vitest";
import { app } from "../app";

describe("delivery directory", () => {
  it("filters cities by query", async () => {
    const response = await app.request("/delivery/cities?q=Київ");
    const body = (await response.json()) as { items: Array<{ id: string }> };

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(body.items.map((city) => city.id)).toContain("city-kyiv");
  });

  it("returns warehouses for a city and type", async () => {
    const response = await app.request(
      "/delivery/warehouses?cityId=city-lviv&type=parcel_locker"
    );
    const body = (await response.json()) as {
      items: Array<{ cityId: string; type: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((item) => item.cityId === "city-lviv")).toBe(true);
    expect(body.items.every((item) => item.type === "parcel_locker")).toBe(true);
  });
});

describe("delivery quote stub", () => {
  it("returns the fixed demo tariff", async () => {
    const response = await app.request("/delivery/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cityId: "city-kyiv",
        warehouseId: "city-kyiv-branch-1"
      })
    });
    const body = (await response.json()) as {
      deliveryMinor: number;
      currency: string;
    };

    expect(response.status).toBe(200);
    expect(body.deliveryMinor).toBe(8000);
    expect(body.currency).toBe("UAH");
  });

  it("rejects a warehouse from another city", async () => {
    const response = await app.request("/delivery/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cityId: "city-kyiv",
        warehouseId: "city-lviv-branch-1"
      })
    });

    expect(response.status).toBe(422);
  });
});
