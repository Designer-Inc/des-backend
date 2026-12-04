import { describe, expect, it } from "vitest";
import { validateCanvas } from "./design-canvas";

const area = { id: "e0000000-0000-0000-0000-000000000001", widthMm: 300, heightMm: 400 };
const base = {
  version: "fabric@6",
  unit: "px",
  printAreaId: area.id,
  widthMm: 300,
  heightMm: 400,
  pxPerMm: 3.7795
};

describe("design canvas validation", () => {
  it("accepts a text object with a known font", () => {
    expect(
      validateCanvas(
        { ...base, objects: [{ type: "textbox", fontFamily: "inter", text: "Hello" }] },
        area
      )
    ).toEqual([]);
  });

  it("rejects an unknown font and image without fileId", () => {
    const errors = validateCanvas(
      {
        ...base,
        objects: [
          { type: "textbox", fontFamily: "comic-sans" },
          { type: "image" }
        ]
      },
      area
    );
    expect(errors.join(" ")).toContain("fontFamily");
    expect(errors.join(" ")).toContain("fileId");
  });

  it("rejects more than 20 objects and a mismatched print area", () => {
    const errors = validateCanvas(
      {
        ...base,
        widthMm: 100,
        printAreaId: "e0000000-0000-0000-0000-000000000002",
        objects: Array.from({ length: 21 }, () => ({ type: "shape" }))
      },
      area
    );
    expect(errors.join(" ")).toContain("at most 20");
    expect(errors.join(" ")).toContain("widthMm");
  });
});
