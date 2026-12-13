import { describe, expect, it } from "vitest";
import {
  deliveryEta,
  deliveryQuote,
  estimateDeliveryDay,
  kyivDate,
  newYearOrderDeadline
} from "./delivery";

// Noon in Kyiv (UTC+2 in winter) on a given calendar day.
const kyivNoon = (day: string) => new Date(`${day}T10:00:00Z`);

describe("kyivDate", () => {
  it("uses the Kyiv calendar day, not UTC", () => {
    expect(kyivDate(new Date("2026-12-10T21:30:00Z"))).toBe("2026-12-10");
    expect(kyivDate(new Date("2026-12-10T22:30:00Z"))).toBe("2026-12-11");
  });
});

describe("estimateDeliveryDay", () => {
  it("adds two business days of production and the carrier estimate", () => {
    // Sun -> production Mon, Tue -> delivery Wed, Thu, Fri.
    expect(estimateDeliveryDay("2026-12-13", 3)).toBe("2026-12-18");
    // Thu -> production Fri, Mon -> delivery Tue, Wed, Thu.
    expect(estimateDeliveryDay("2026-12-10", 3)).toBe("2026-12-17");
  });

  it("does not produce on weekends", () => {
    // Fri and Sat orders both start production on Monday.
    expect(estimateDeliveryDay("2026-12-11", 3)).toBe("2026-12-18");
    expect(estimateDeliveryDay("2026-12-12", 3)).toBe("2026-12-18");
  });

  it("delivers on Saturday but skips Sunday", () => {
    // Tue -> production Wed, Thu -> delivery Fri, Sat, (Sun) Mon.
    expect(estimateDeliveryDay("2026-12-15", 3)).toBe("2026-12-21");
  });

  it("crosses month and year boundaries", () => {
    expect(estimateDeliveryDay("2026-11-27", 3)).toBe("2026-12-04");
    expect(estimateDeliveryDay("2026-12-31", 3)).toBe("2027-01-07");
  });
});

describe("deliveryEta", () => {
  it("follows the Kyiv day at midnight", () => {
    expect(deliveryEta(new Date("2026-12-10T21:30:00Z"), 3).estimatedDeliveryDate).toBe("2026-12-17");
    expect(deliveryEta(new Date("2026-12-10T22:30:00Z"), 3).estimatedDeliveryDate).toBe("2026-12-18");
  });

  it("flags deliveries that slip past Dec 31", () => {
    expect(deliveryEta(kyivNoon("2026-12-24"), 3)).toEqual({
      estimatedDeliveryDate: "2026-12-31",
      arrivesBeforeNewYear: true
    });
    expect(deliveryEta(kyivNoon("2026-12-25"), 3)).toEqual({
      estimatedDeliveryDate: "2027-01-01",
      arrivesBeforeNewYear: false
    });
    // The courier is a day faster and still makes it.
    expect(deliveryEta(kyivNoon("2026-12-25"), 2).arrivesBeforeNewYear).toBe(true);
  });

  it("counts the next New Year for orders placed in January", () => {
    expect(deliveryEta(kyivNoon("2027-01-04"), 3)).toEqual({
      estimatedDeliveryDate: "2027-01-09",
      arrivesBeforeNewYear: true
    });
  });
});

describe("newYearOrderDeadline", () => {
  it("is the last December day whose slowest delivery lands by Dec 31", () => {
    expect(newYearOrderDeadline(kyivNoon("2026-12-01"))).toBe("2026-12-24");
    expect(newYearOrderDeadline(kyivNoon("2026-12-13"))).toBe("2026-12-24");
    // Dec 31 2027 is a Friday: weekend orders still start production on Monday.
    expect(newYearOrderDeadline(kyivNoon("2027-12-05"))).toBe("2027-12-26");
  });

  it("stays defined on Dec 31 even after the deadline passed", () => {
    expect(newYearOrderDeadline(new Date("2026-12-31T21:30:00Z"))).toBe("2026-12-24");
  });

  it("is null outside December", () => {
    expect(newYearOrderDeadline(kyivNoon("2026-11-30"))).toBeNull();
    expect(newYearOrderDeadline(new Date("2026-12-31T22:30:00Z"))).toBeNull();
    expect(newYearOrderDeadline(kyivNoon("2027-01-05"))).toBeNull();
  });
});

describe("deliveryQuote", () => {
  it("adds the delivery date and holiday flag", () => {
    expect(deliveryQuote("city-kyiv", "courier", kyivNoon("2026-12-13"))).toMatchObject({
      method: "courier",
      estimatedDaysMax: 2,
      estimatedDeliveryDate: "2026-12-17",
      arrivesBeforeNewYear: true
    });
  });
});
