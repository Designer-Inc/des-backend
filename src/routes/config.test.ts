import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tables } from "../test/fake-supabase";

const state = vi.hoisted(() => ({ tables: {} as Tables }));

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return { adminClient: () => createFakeSupabase(state.tables) };
});

const { app } = await import("../app");

const holiday = {
  product_id: null,
  min_quantity: 1,
  discount_percent: "10.00",
  is_active: true,
  starts_at: "2026-12-14T22:00:00+00:00",
  ends_at: "2027-01-07T21:59:59+00:00"
};

async function holidayAt(iso: string) {
  vi.setSystemTime(new Date(iso));
  const response = await app.request("/config", {}, {});
  expect(response.status).toBe(200);
  return ((await response.json()) as { holiday: { discount: unknown } }).holiday.discount;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.tables = {
    discount_tiers: [
      { product_id: null, min_quantity: 10, discount_percent: 5, is_active: true },
      { product_id: null, min_quantity: 50, discount_percent: 10, is_active: true },
      holiday
    ]
  };
});

afterEach(() => vi.useRealTimers());

describe("GET /config holiday.discount", () => {
  it("returns the live global promotion", async () => {
    expect(await holidayAt("2026-12-20T10:00:00Z")).toEqual({
      percent: 10,
      endsAt: "2027-01-07T21:59:59.000Z"
    });
  });

  it("picks the highest percent among single-item global promotions", async () => {
    state.tables.discount_tiers!.push(
      { ...holiday, min_quantity: 0 as unknown as number, discount_percent: 15, ends_at: "2026-12-24T21:59:59+00:00" },
      { ...holiday, min_quantity: 5, discount_percent: 30 },
      { ...holiday, product_id: "p1", discount_percent: 40 }
    );
    expect(await holidayAt("2026-12-20T10:00:00Z")).toEqual({
      percent: 15,
      endsAt: "2026-12-24T21:59:59.000Z"
    });
  });

  it("is null before the start and after the end", async () => {
    expect(await holidayAt("2026-12-14T21:00:00Z")).toBeNull();
    expect(await holidayAt("2027-01-07T22:00:00Z")).toBeNull();
  });

  it("is null when there is no promotion or it is switched off", async () => {
    state.tables.discount_tiers = state.tables.discount_tiers!.slice(0, 2);
    expect(await holidayAt("2026-12-20T10:00:00Z")).toBeNull();
    state.tables.discount_tiers.push({ ...holiday, is_active: false });
    expect(await holidayAt("2026-12-20T10:00:00Z")).toBeNull();
  });
});
