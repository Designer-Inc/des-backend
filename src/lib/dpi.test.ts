import { describe, expect, it } from "vitest";
import { canvasDpiWarnings } from "./dpi";

const pxPerMm = 3.7795;

function object(fileId: string, width: number) {
  return { type: "image", fileId, width, scaleX: 1 };
}

describe("canvas DPI warnings", () => {
  it("accepts images at 150 DPI and above", () => {
    // 300 mm printed width needs >= 1772 px for 150 DPI.
    const warnings = canvasDpiWarnings([object("f1", 1134)], pxPerMm, new Map([["f1", 2000]]));
    expect(warnings).toEqual([]);
  });

  it("warns between 72 and 149 DPI", () => {
    const warnings = canvasDpiWarnings([object("f1", 1134)], pxPerMm, new Map([["f1", 1200]]));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe("DPI_WARNING");
  });

  it("blocks below 72 DPI", () => {
    const warnings = canvasDpiWarnings([object("f1", 1134)], pxPerMm, new Map([["f1", 500]]));
    expect(warnings[0]?.code).toBe("DPI_TOO_LOW");
  });

  it("skips text objects and unknown files", () => {
    const warnings = canvasDpiWarnings(
      [{ type: "textbox", fileId: "f1", width: 100 }, object("f2", 100)],
      pxPerMm,
      new Map()
    );
    expect(warnings).toEqual([]);
  });
});
