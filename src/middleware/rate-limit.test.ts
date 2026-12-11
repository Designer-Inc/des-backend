import { beforeEach, describe, expect, it } from "vitest";
import { consume, resetRateLimits } from "./rate-limit";

beforeEach(() => resetRateLimits());

describe("rate limit buckets", () => {
  it("allows the limit and blocks the next request", () => {
    const now = 1_000_000;
    expect(consume("login:1.2.3.4", 2, 60, now)).toBe(true);
    expect(consume("login:1.2.3.4", 2, 60, now)).toBe(true);
    expect(consume("login:1.2.3.4", 2, 60, now)).toBe(false);
  });

  it("resets after the window", () => {
    expect(consume("upload:user", 1, 60, 1_000_000)).toBe(true);
    expect(consume("upload:user", 1, 60, 1_000_001)).toBe(false);
    expect(consume("upload:user", 1, 60, 1_060_001)).toBe(true);
  });
});
