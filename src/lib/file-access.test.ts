import { describe, expect, it } from "vitest";
import { canReadFile, isPublicFile, visibilityForKind } from "./file-access";

describe("file visibility", () => {
  it("makes editor and catalog files public", () => {
    expect(visibilityForKind("artwork")).toBe("public");
    expect(visibilityForKind("preview")).toBe("public");
    expect(visibilityForKind("product_image")).toBe("public");
    expect(visibilityForKind("avatar")).toBe("public");
  });

  it("keeps brand, list, print and invoice files private", () => {
    expect(visibilityForKind("vector")).toBe("private");
    expect(visibilityForKind("brand_asset")).toBe("private");
    expect(visibilityForKind("personalization_list")).toBe("private");
    expect(visibilityForKind("print_file")).toBe("private");
    expect(visibilityForKind("invoice")).toBe("private");
  });
});

describe("file access", () => {
  it("lets anyone read a public file", () => {
    expect(canReadFile({ owner_id: "u1", visibility: "public", kind: "vector" }, null)).toBe(true);
  });

  it("treats old private artwork rows as public by kind", () => {
    expect(isPublicFile({ visibility: "private", kind: "artwork" })).toBe(true);
    expect(isPublicFile({ visibility: "private", kind: "print_file" })).toBe(false);
  });

  it("requires owner or staff for a private file", () => {
    const file = { owner_id: "u1", visibility: "private", kind: "print_file" };
    expect(canReadFile(file, null)).toBe(false);
    expect(canReadFile(file, { id: "u2", role: "customer" })).toBe(false);
    expect(canReadFile(file, { id: "u1", role: "customer" })).toBe(true);
    expect(canReadFile(file, { id: "u2", role: "moderator" })).toBe(false);
    expect(canReadFile(file, { id: "u2", role: "admin" })).toBe(true);
  });
});
