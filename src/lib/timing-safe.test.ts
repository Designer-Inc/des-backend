import { describe, expect, it } from "vitest";
import { timingSafeEqual } from "./timing-safe";

describe("timingSafeEqual", () => {
  it("accepts equal strings", () => {
    expect(timingSafeEqual("abc+/=", "abc+/=")).toBe(true);
    expect(timingSafeEqual("", "")).toBe(true);
  });

  it("rejects different strings of the same length", () => {
    expect(timingSafeEqual("abcdef", "abcdeg")).toBe(false);
  });

  it("rejects strings of different length", () => {
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });

  it("compares multi-byte characters by bytes", () => {
    expect(timingSafeEqual("ї", "ї")).toBe(true);
    expect(timingSafeEqual("ї", "і")).toBe(false);
  });
});
