import { describe, expect, it } from "vitest";
import { mapBonus, type BonusContext } from "./admin-bonuses";

const context: BonusContext = {
  authors: new Map([["a1", { id: "a1", full_name: "Максим", email: "m@example.com" }]]),
  designs: new Map([["d1", { id: "d1", title: "Соняшник" }]]),
  orderItems: new Map([["i1", { id: "i1", order_id: "o1" }]]),
  orders: new Map([["o1", { id: "o1", order_number: "DZ-1" }]])
};

describe("mapBonus", () => {
  it("joins author, design and order into one row", () => {
    expect(
      mapBonus(
        {
          id: "b1",
          order_item_id: "i1",
          author_id: "a1",
          design_id: "d1",
          amount_minor: "1500",
          percent: "10.00",
          status: "accrued",
          created_at: "2026-12-01T10:00:00Z",
          paid_at: null
        },
        context
      )
    ).toMatchObject({
      id: "b1",
      amountMinor: 1500,
      percent: 10,
      status: "accrued",
      author: { id: "a1", fullName: "Максим", email: "m@example.com" },
      design: { id: "d1", title: "Соняшник" },
      order: { id: "o1", orderNumber: "DZ-1" }
    });
  });
});
