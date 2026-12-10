import { describe, expect, it } from "vitest";
import { companyInputSchema, companyUpsertRow, mapCompanyProfile } from "./company";

const valid = {
  companyName: "ТОВ Принт",
  legalName: "Товариство з обмеженою відповідальністю Принт",
  taxId: "12345678",
  iban: "UA21 3223 1300 0002 6007 2335 6600 1",
  bankName: "Монобанк",
  legalAddress: "м. Київ, вул. Хрещатик, 1",
  contactName: "Андрій Коваль",
  contactPhone: "+380501112233",
  contactEmail: "andrii@example.com"
};

describe("companyInputSchema", () => {
  it("accepts a complete profile and normalises the IBAN", () => {
    const parsed = companyInputSchema.parse(valid);
    expect(parsed.iban).toBe("UA213223130000026007233566001");
    expect(companyInputSchema.parse({ ...valid, iban: "ua213223130000026007233566001" }).iban).toBe(
      "UA213223130000026007233566001"
    );
  });

  it("trims text fields", () => {
    expect(companyInputSchema.parse({ ...valid, companyName: "  ТОВ Принт  " }).companyName).toBe("ТОВ Принт");
  });

  it.each([
    ["missing field", { ...valid, bankName: undefined }],
    ["short tax id", { ...valid, taxId: "1234567" }],
    ["long tax id", { ...valid, taxId: "1234567890123" }],
    ["short IBAN", { ...valid, iban: "UA12" }],
    ["long IBAN", { ...valid, iban: `UA${"1".repeat(40)}` }],
    ["short phone", { ...valid, contactPhone: "12345" }],
    ["bad email", { ...valid, contactEmail: "not-an-email" }],
    ["short address", { ...valid, legalAddress: "м." }],
    ["blank name", { ...valid, companyName: "   " }]
  ])("rejects %s", (_label, body) => {
    expect(companyInputSchema.safeParse(body).success).toBe(false);
  });

  it("checks the IBAN length after removing spaces, not before", () => {
    const spaced = `${"A ".repeat(8)}B`; // 17 символів із пробілами, 9 без
    expect(companyInputSchema.safeParse({ ...valid, iban: spaced }).success).toBe(false);
  });
});

describe("companyUpsertRow", () => {
  it("maps to snake_case and never carries is_verified", () => {
    const row = companyUpsertRow("u1", companyInputSchema.parse(valid));
    expect(row).toMatchObject({
      user_id: "u1",
      company_name: "ТОВ Принт",
      tax_id: "12345678",
      iban: "UA213223130000026007233566001",
      contact_email: "andrii@example.com"
    });
    expect("is_verified" in row).toBe(false);
  });
});

describe("mapCompanyProfile", () => {
  it("maps a row to the contract", () => {
    expect(
      mapCompanyProfile({
        user_id: "u1",
        company_name: "A",
        legal_name: "B",
        tax_id: "12345678",
        iban: "UA21",
        bank_name: "C",
        legal_address: "D",
        contact_name: "E",
        contact_phone: "F",
        contact_email: "g@h.com",
        is_verified: true,
        updated_at: "t"
      })
    ).toEqual({
      userId: "u1",
      companyName: "A",
      legalName: "B",
      taxId: "12345678",
      iban: "UA21",
      bankName: "C",
      legalAddress: "D",
      contactName: "E",
      contactPhone: "F",
      contactEmail: "g@h.com",
      isVerified: true,
      updatedAt: "t"
    });
  });
});
