import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("delivery methods", () => {
  const quote = (cityId: string, warehouseId: string) =>
    app.request("/delivery/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cityId, warehouseId })
    });

  it("lists branch, parcel locker and courier with prices", async () => {
    const response = await app.request("/delivery/methods");
    const body = (await response.json()) as {
      items: Array<{ id: string; priceMinor: number }>;
    };

    expect(response.status).toBe(200);
    expect(body.items.map((item) => [item.id, item.priceMinor])).toEqual([
      ["branch", 8000],
      ["parcel_locker", 6000],
      ["courier", 14000]
    ]);
  });

  it("prices a directory parcel locker by its method", async () => {
    const response = await quote("city-chernivtsi", "city-chernivtsi-locker-2");
    const body = (await response.json()) as { method: string; deliveryMinor: number };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ method: "parcel_locker", deliveryMinor: 6000 });
  });

  it("accepts a typed city with a numbered branch", async () => {
    const response = await quote("custom:Кам'янець-Подільський", "branch:14");
    const body = (await response.json()) as { method: string; deliveryMinor: number };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ method: "branch", deliveryMinor: 8000 });
  });

  it("accepts courier delivery to any valid city", async () => {
    const response = await quote("custom:Бровари", "courier");
    const body = (await response.json()) as { method: string; deliveryMinor: number };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ method: "courier", deliveryMinor: 14000 });
  });

  it.each([
    ["custom:", "courier"],
    ["custom: ", "branch:1"],
    ["city-atlantis", "courier"],
    ["custom:Бровари", "city-kyiv-branch-1"],
    ["custom:Бровари", "branch:0"],
    ["custom:Бровари", "branch:123456"],
    ["custom:Бровари", "pickup:1"]
  ])("rejects city %s with point %s", async (cityId, warehouseId) => {
    const response = await quote(cityId, warehouseId);
    expect(response.status).toBe(422);
  });
});

describe("holiday delivery estimate", () => {
  afterEach(() => vi.useRealTimers());

  it("returns the delivery date in /delivery/quote", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    const response = await app.request("/delivery/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cityId: "city-kyiv", warehouseId: "city-kyiv-branch-1" })
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      estimatedDeliveryDate: "2027-01-01",
      arrivesBeforeNewYear: false
    });
  });

  it("exposes the New Year order deadline in /config during December", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-13T10:00:00Z"));
    const december = (await (await app.request("/config", {}, {})).json()) as {
      holiday: { newYearOrderDeadline: string | null };
    };
    expect(december.holiday).toMatchObject({ newYearOrderDeadline: "2026-12-24" });

    vi.setSystemTime(new Date("2027-02-01T10:00:00Z"));
    const february = (await (await app.request("/config", {}, {})).json()) as {
      holiday: { newYearOrderDeadline: string | null };
    };
    expect(february.holiday).toMatchObject({ newYearOrderDeadline: null });
  });
});
