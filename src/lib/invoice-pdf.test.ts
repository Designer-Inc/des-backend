import { existsSync, readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadInvoiceFonts, renderInvoicePdf, wrapText, type InvoicePdfData } from "./invoice-pdf";

const charWidth = (value: string) => [...value].length * 5;

describe("wrapText", () => {
  it("wraps on spaces within the width", () => {
    expect(wrapText("аа бб вв гг", charWidth, 25)).toEqual(["аа бб", "вв гг"]);
  });

  it("splits a word that is longer than the line", () => {
    expect(wrapText("абвгдеєжзик", charWidth, 20)).toEqual(["абвг", "деєж", "зик"]);
  });

  it("keeps explicit line breaks and empty text", () => {
    expect(wrapText("а\nб", charWidth, 100)).toEqual(["а", "б"]);
    expect(wrapText("", charWidth, 100)).toEqual([""]);
  });
});

describe("loadInvoiceFonts", () => {
  it("downloads the regular and bold Inter files", async () => {
    const urls: string[] = [];
    const fonts = await loadInvoiceFonts("https://assets.test", async (url) => {
      urls.push(url);
      return new Uint8Array([urls.length]);
    });
    expect(urls.sort()).toEqual([
      "https://assets.test/fonts/inter/Inter-400.ttf",
      "https://assets.test/fonts/inter/Inter-700.ttf"
    ]);
    expect(fonts.regular).toHaveLength(1);
  });
});

// Шрифтів у репозиторії бекенду немає: вони лежать у des-docs/assets/fonts. Тест працює, якщо їх вказано.
const fontDir = process.env.DES_FONTS_DIR ?? "../des-docs/assets/fonts";
const hasFonts = existsSync(`${fontDir}/inter/Inter-400.ttf`);

describe.skipIf(!hasFonts)("renderInvoicePdf with real fonts", () => {
  const data: InvoicePdfData = {
    number: "INV-2026-000007",
    orderNumber: "DZ-20261206-AB12CD34",
    issuedAt: "2026-12-06T10:00:00Z",
    dueAt: "2026-12-09T10:00:00Z",
    currency: "UAH",
    seller: null,
    payer: {
      legalName: "ТОВ «Принт»",
      companyName: "Принт",
      taxId: "12345678",
      iban: "UA213223130000026007233566001",
      bankName: "Банк",
      legalAddress: "Київ",
      contactName: "Андрій",
      contactPhone: "+380501112233",
      contactEmail: "a@example.com"
    },
    lines: Array.from({ length: 45 }, (_, index) => ({
      position: index + 1,
      name: "Худі «Стиляги», білий / M",
      quantity: 10,
      unitPriceMinor: 129900,
      discountPercent: 5,
      lineTotalMinor: 1234050
    })),
    subtotalMinor: 100,
    discountMinor: 10,
    deliveryMinor: 0,
    totalMinor: 90
  };

  it("builds a multi-page PDF with embedded Cyrillic fonts", async () => {
    const fonts = await loadInvoiceFonts("https://x", async (url) =>
      new Uint8Array(readFileSync(`${fontDir}/${url.split("/fonts/")[1]}`))
    );
    const bytes = await renderInvoicePdf(data, fonts);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBeGreaterThan(1);
    expect(parsed.getTitle()).toBe("Рахунок-фактура INV-2026-000007");
  });
});
