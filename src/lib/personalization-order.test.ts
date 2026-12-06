import { describe, expect, it } from "vitest";
import { personalizationMismatch, type OrderListRow } from "./personalization-order";

const list: OrderListRow = { id: "l1", user_id: "u1", row_count: 10, status: "parsed" };
const canvas = { objects: [{ type: "textbox", id: "txt" }] };
const line = { quantity: 10, personalizationListId: "l1", personalizationTextElementId: "txt" };

describe("personalizationMismatch", () => {
  it("is fine without a list or with a matching one", () => {
    expect(personalizationMismatch({ quantity: 3 }, null, "u1", null)).toBeNull();
    expect(personalizationMismatch(line, list, "u1", canvas)).toBeNull();
  });

  it("rejects unknown, foreign and anonymous lists the same way", () => {
    const message = "Список імен не знайдено";
    expect(personalizationMismatch(line, null, "u1", canvas)).toBe(message);
    expect(personalizationMismatch(line, { ...list, user_id: "u2" }, "u1", canvas)).toBe(message);
    expect(personalizationMismatch(line, list, null, canvas)).toBe(message);
  });

  it("rejects lists with errors", () => {
    expect(personalizationMismatch(line, { ...list, status: "invalid" }, "u1", canvas)).toContain(
      "помилки"
    );
  });

  it("requires names to equal the quantity", () => {
    expect(personalizationMismatch({ ...line, quantity: 12 }, list, "u1", canvas)).toBe(
      "Кількість імен (10) має дорівнювати кількості товару (12)"
    );
  });

  it("requires an existing text element in the design", () => {
    expect(
      personalizationMismatch({ ...line, personalizationTextElementId: null }, list, "u1", canvas)
    ).toContain("Оберіть");
    expect(
      personalizationMismatch({ ...line, personalizationTextElementId: "nope" }, list, "u1", canvas)
    ).toContain("немає в дизайні");
    expect(personalizationMismatch(line, list, "u1", null)).toContain("немає в дизайні");
  });
});
