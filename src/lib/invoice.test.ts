import { describe, expect, it } from "vitest";
import {
  dueAt,
  formatDate,
  formatMoney,
  groupIban,
  mapInvoice,
  sellerFromEnv,
  type InvoiceRow
} from "./invoice";

describe("formatMoney", () => {
  it("formats minor units as 1 234,50 ₴ with non-breaking spaces", () => {
    expect(formatMoney(123450)).toBe("1 234,50 ₴");
    expect(formatMoney(5)).toBe("0,05 ₴");
    expect(formatMoney(100000000)).toBe("1 000 000,00 ₴");
  });

  it("handles negatives and other currencies", () => {
    expect(formatMoney(-19500)).toBe("-195,00 ₴");
    expect(formatMoney(1000, "USD")).toBe("10,00 USD");
  });
});

describe("formatDate", () => {
  it("uses Europe/Kyiv, so late UTC evenings roll to the next day", () => {
    expect(formatDate("2026-12-06T22:30:00Z")).toBe("07.12.2026");
    expect(formatDate("2026-07-06T21:30:00Z")).toBe("07.07.2026");
    expect(formatDate("2026-12-06T10:00:00Z")).toBe("06.12.2026");
  });
});

describe("dueAt", () => {
  it("adds whole days", () => {
    expect(dueAt(new Date("2026-12-06T10:00:00Z"), 3).toISOString()).toBe("2026-12-09T10:00:00.000Z");
  });
});

describe("sellerFromEnv", () => {
  const full = {
    INVOICE_SELLER_NAME: " ТОВ Тест ",
    INVOICE_SELLER_TAX_ID: "12345678",
    INVOICE_SELLER_IBAN: "ua21 3223 1300 0002 6007 2335 6600 1",
    INVOICE_SELLER_BANK: "Банк",
    INVOICE_SELLER_ADDRESS: "Київ"
  };

  it("returns all fields, normalising IBAN and trimming", () => {
    expect(sellerFromEnv(full)).toEqual({
      name: "ТОВ Тест",
      taxId: "12345678",
      iban: "UA213223130000026007233566001",
      bankName: "Банк",
      address: "Київ"
    });
  });

  it("returns null unless every field is set", () => {
    expect(sellerFromEnv({})).toBeNull();
    expect(sellerFromEnv({ ...full, INVOICE_SELLER_IBAN: "  " })).toBeNull();
    expect(sellerFromEnv({ ...full, INVOICE_SELLER_ADDRESS: undefined })).toBeNull();
  });
});

describe("groupIban", () => {
  it("groups by four", () => {
    expect(groupIban("UA213223130000026007233566001")).toBe("UA21 3223 1300 0002 6007 2335 6600 1");
  });
});

describe("mapInvoice", () => {
  const row: InvoiceRow = {
    id: "i1",
    order_id: "o1",
    number: "INV-2026-000001",
    status: "issued",
    total_minor: 1000,
    currency: "UAH",
    issued_at: "2026-12-06T10:00:00Z",
    due_at: "2026-12-09T10:00:00Z",
    paid_at: null,
    pdf_file_id: null,
    company_snapshot: { secret: "not exposed" }
  };

  it("maps to the contract and never leaks the snapshot", () => {
    const dto = mapInvoice(row);
    expect(dto).toMatchObject({ id: "i1", orderId: "o1", number: "INV-2026-000001", pdfUrl: null });
    expect(JSON.stringify(dto)).not.toContain("secret");
  });

  it("links the pdf through the same-origin files path", () => {
    expect(mapInvoice({ ...row, pdf_file_id: "f1" }).pdfUrl).toBe("/api/files/f1");
  });
});
