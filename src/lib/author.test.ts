import { describe, expect, it } from "vitest";
import { deletedAuthEmail, mapAuthorStats, mapEarnings } from "./author";

describe("mapAuthorStats", () => {
  it("converts bigint strings from Postgres to numbers", () => {
    expect(
      mapAuthorStats({
        designs: "4",
        published_designs: 3,
        total_views: "1200",
        total_orders: "30",
        total_copies: "7",
        accrued_minor: "15000",
        paid_minor: "5000"
      })
    ).toEqual({
      designs: 4,
      publishedDesigns: 3,
      totalViews: 1200,
      totalOrders: 30,
      totalCopies: 7,
      accruedMinor: 15000,
      paidMinor: 5000
    });
  });

  it("returns zeros for an author without any data", () => {
    expect(mapAuthorStats(undefined)).toEqual({
      designs: 0,
      publishedDesigns: 0,
      totalViews: 0,
      totalOrders: 0,
      totalCopies: 0,
      accruedMinor: 0,
      paidMinor: 0
    });
    expect(mapAuthorStats(null).designs).toBe(0);
  });
});

describe("mapEarnings", () => {
  const stats = {
    designs: 2,
    published_designs: 1,
    total_views: 0,
    total_orders: 0,
    total_copies: 0,
    accrued_minor: "12000",
    paid_minor: "4500"
  };

  it("derives pending as accrued minus paid", () => {
    const earnings = mapEarnings(stats, []);
    expect(earnings).toMatchObject({ currency: "UAH", accruedMinor: 12000, paidMinor: 4500, pendingMinor: 7500, items: [] });
  });

  it("maps bonus rows and falls back to an empty title", () => {
    const earnings = mapEarnings(stats, [
      { design_id: "d1", amount_minor: 3000, status: "accrued", created_at: "t1", design: { title: "Принт" } },
      { design_id: "d2", amount_minor: 500, status: "void", created_at: "t2", design: { title: null } },
      { design_id: "d3", amount_minor: 100, status: "paid", created_at: "t3", design: null }
    ]);
    expect(earnings.items).toEqual([
      { designId: "d1", designTitle: "Принт", amountMinor: 3000, status: "accrued", createdAt: "t1" },
      { designId: "d2", designTitle: "", amountMinor: 500, status: "void", createdAt: "t2" },
      { designId: "d3", designTitle: "", amountMinor: 100, status: "paid", createdAt: "t3" }
    ]);
  });

  it("is all zero for a new author", () => {
    expect(mapEarnings(undefined, [])).toEqual({
      currency: "UAH",
      accruedMinor: 0,
      paidMinor: 0,
      pendingMinor: 0,
      items: []
    });
  });
});

describe("deletedAuthEmail", () => {
  it("is unique per user and cannot be a real mailbox", () => {
    expect(deletedAuthEmail("abc")).toBe("deleted-abc@deleted.invalid");
    expect(deletedAuthEmail("a")).not.toBe(deletedAuthEmail("b"));
  });
});
