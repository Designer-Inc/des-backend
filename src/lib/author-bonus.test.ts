import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFakeSupabase } from "../test/fake-supabase";
import { bonusForLine, rootAuthorId } from "./author-bonus";

describe("bonusForLine", () => {
  it("pays the root author 10% of the line total", () => {
    expect(bonusForLine("author-1", "buyer-1", 100_000, 10)).toBe(10_000);
  });

  it("pays nothing when the buyer is the root author", () => {
    expect(bonusForLine("buyer-1", "buyer-1", 100_000, 10)).toBe(0);
  });

  it("pays nothing when the root author is unknown", () => {
    expect(bonusForLine(null, "buyer-1", 100_000, 10)).toBe(0);
  });

  it("rounds half-up to a whole kopiyka", () => {
    expect(bonusForLine("author-1", "buyer-1", 999, 7.5)).toBe(75);
  });
});

describe("rootAuthorId", () => {
  it("follows the fork chain to the root author", async () => {
    const admin = createFakeSupabase({
      designs: [
        { id: "a", author_id: "u1", forked_from_id: "b" },
        { id: "b", author_id: "u2", forked_from_id: "c" },
        { id: "c", author_id: "u3", forked_from_id: null }
      ]
    });
    await expect(rootAuthorId(admin as unknown as SupabaseClient, "a")).resolves.toBe("u3");
  });

  it("returns null for an unknown design", async () => {
    const admin = createFakeSupabase({ designs: [] });
    await expect(
      rootAuthorId(admin as unknown as SupabaseClient, "missing")
    ).resolves.toBeNull();
  });
});
