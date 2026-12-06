import { describe, expect, it } from "vitest";
import { fontConfig } from "../config/fonts";
import {
  MIN_FONT_SIZE_PT,
  checkNamesFit,
  createFontMeasurer,
  findTextElement,
  pickFontFile,
  pxToPt,
  type TextElement,
  type TextMeasurer
} from "./personalization-fit";

// Умовний шрифт: кожен символ займає 0.5 em.
const halfEm: TextMeasurer = async (text) => [...text].length * 0.5;
const PX_PER_MM = 3.7795;

function element(overrides: Partial<TextElement> = {}): TextElement {
  return {
    id: "txt",
    type: "textbox",
    fontFamily: "inter",
    fontSize: 40,
    fontWeight: 700,
    width: 400,
    padding: 0,
    scaleX: 1,
    scaleY: 1,
    ...overrides
  };
}

describe("pxToPt", () => {
  it("converts canvas pixels through millimetres", () => {
    // 3.7795 px = 1 mm = 2.8346 pt
    expect(pxToPt(3.7795, PX_PER_MM)).toBeCloseTo(2.8346, 3);
  });
});

describe("findTextElement", () => {
  it("finds only textbox objects by id", () => {
    const canvas = {
      objects: [
        { type: "image", id: "a" },
        { type: "textbox", id: "a2" }
      ]
    };
    expect(findTextElement(canvas, "a")).toBeNull();
    expect(findTextElement(canvas, "a2")?.id).toBe("a2");
    expect(findTextElement(null, "a2")).toBeNull();
  });
});

describe("checkNamesFit", () => {
  it("fits when the longest name is within the width", async () => {
    // 10 символів * 0.5 * 40 px = 200 px < 400 px
    const result = await checkNamesFit(["Олена", "Анастасія"], element(), PX_PER_MM, halfEm);
    expect(result.fits).toBe(true);
    expect(result.longestName).toBe("Анастасія");
    expect(result.overflowNames).toEqual([]);
    expect(result.message).toBeUndefined();
    expect(result.recommendedFontSizePt).toBe(Math.floor(pxToPt(40, PX_PER_MM) * 10) / 10);
  });

  it("reports overflowing names and a proportionally smaller font", async () => {
    const long = "Костянтин-Олександр"; // 19 * 0.5 * 40 = 380 -> fits; use bigger font
    const result = await checkNamesFit(
      ["Іван", long],
      element({ fontSize: 80 }),
      PX_PER_MM,
      halfEm
    );
    // 19 * 0.5 * 80 = 760 px проти 400 px
    expect(result.fits).toBe(false);
    expect(result.overflowNames).toEqual([long]);
    expect(result.longestName).toBe(long);
    const expected = Math.floor(pxToPt(80, PX_PER_MM) * (400 / 760) * 10) / 10;
    expect(result.recommendedFontSizePt).toBeCloseTo(expected, 1);
    expect(result.message).toContain("1 з 2");
  });

  it("never recommends below the 8 pt minimum", async () => {
    const result = await checkNamesFit(
      ["А".repeat(80)],
      element({ fontSize: 40, width: 100 }),
      PX_PER_MM,
      halfEm
    );
    expect(result.fits).toBe(false);
    expect(result.recommendedFontSizePt).toBe(MIN_FONT_SIZE_PT);
    expect(result.message).toContain("навіть");
  });

  it("subtracts padding on both sides", async () => {
    const names = ["А".repeat(18)]; // 18 * 0.5 * 40 = 360 px
    const noPadding = await checkNamesFit(names, element({ padding: 0 }), PX_PER_MM, halfEm);
    const padded = await checkNamesFit(names, element({ padding: 30 }), PX_PER_MM, halfEm);
    expect(noPadding.fits).toBe(true);
    expect(padded.fits).toBe(false);
  });

  it("includes charSpacing, which Fabric adds after every character", async () => {
    const names = ["А".repeat(18)];
    const spaced = await checkNamesFit(names, element({ charSpacing: 250 }), PX_PER_MM, halfEm);
    // 360 + 18 * 0.25 * 40 = 540 px > 400 px
    expect(spaced.fits).toBe(false);
  });

  it("does not depend on scaleX, which scales box and text alike", async () => {
    const names = ["А".repeat(18)];
    const one = await checkNamesFit(names, element(), PX_PER_MM, halfEm);
    const two = await checkNamesFit(names, element({ scaleX: 2 }), PX_PER_MM, halfEm);
    expect(two.fits).toBe(one.fits);
  });

  it("passes weight and style to the measurer", async () => {
    const seen: unknown[] = [];
    await checkNamesFit(
      ["Іван"],
      element({ fontWeight: "bold", fontStyle: "italic", fontFamily: "Caveat" }),
      PX_PER_MM,
      async (_text, font) => {
        seen.push(font);
        return 1;
      }
    );
    expect(seen).toEqual([{ family: "caveat", weight: 700, italic: true }]);
  });

  it("rejects elements without usable geometry", async () => {
    await expect(
      checkNamesFit(["Іван"], element({ width: 0 }), PX_PER_MM, halfEm)
    ).rejects.toThrow("TEXT_ELEMENT_GEOMETRY");
    await expect(
      checkNamesFit(["Іван"], element({ padding: 250 }), PX_PER_MM, halfEm)
    ).rejects.toThrow("TEXT_ELEMENT_GEOMETRY");
    await expect(checkNamesFit(["Іван"], element(), 0, halfEm)).rejects.toThrow(
      "TEXT_ELEMENT_GEOMETRY"
    );
  });
});

describe("pickFontFile", () => {
  const configs = fontConfig("https://assets.test/");
  const inter = configs.find((item) => item.id === "inter")!;
  const caveat = configs.find((item) => item.id === "caveat")!;

  it("picks the exact weight and style", () => {
    expect(pickFontFile(inter, { family: "inter", weight: 700, italic: true })).toBe(
      "https://assets.test/fonts/inter/Inter-Italic-700.ttf"
    );
    expect(pickFontFile(inter, { family: "inter", weight: 400, italic: false })).toBe(
      "https://assets.test/fonts/inter/Inter-400.ttf"
    );
  });

  it("falls back to the upright file when italic is missing", () => {
    expect(pickFontFile(caveat, { family: "caveat", weight: 700, italic: true })).toBe(
      "https://assets.test/fonts/caveat/Caveat-700.ttf"
    );
  });
});

describe("createFontMeasurer", () => {
  it("rejects unknown fonts before any network call", async () => {
    let calls = 0;
    const measure = createFontMeasurer("https://assets.test", async () => {
      calls += 1;
      return new Uint8Array();
    });
    await expect(measure("Іван", { family: "comic", weight: 400, italic: false })).rejects.toThrow(
      "FONT_NOT_FOUND"
    );
    expect(calls).toBe(0);
  });

  it("does not cache a failed download", async () => {
    let calls = 0;
    const measure = createFontMeasurer("https://assets.test/retry", async () => {
      calls += 1;
      throw new Error("FONT_FETCH_500");
    });
    const font = { family: "inter", weight: 400, italic: false };
    await expect(measure("a", font)).rejects.toThrow("FONT_FETCH_500");
    await expect(measure("a", font)).rejects.toThrow("FONT_FETCH_500");
    expect(calls).toBe(2);
  });
});
