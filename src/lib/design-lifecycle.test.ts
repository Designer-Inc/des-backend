import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import {
  assertPublishable,
  forkedTitle,
  isForkable,
  nextVersionNumber,
  staffRole
} from "./design-lifecycle";

const canvas = { objects: [{ type: "image" }] };

function catchError(fn: () => void): AppError {
  try {
    fn();
  } catch (error) {
    return error as AppError;
  }
  throw new Error("expected AppError");
}

describe("assertPublishable", () => {
  it("accepts a draft with a title and a non-empty canvas", () => {
    expect(() =>
      assertPublishable({ status: "draft", title: "Мій принт", canvas })
    ).not.toThrow();
  });

  it("accepts a rejected design so the author can fix and resubmit", () => {
    expect(() =>
      assertPublishable({ status: "rejected", title: "Мій принт", canvas })
    ).not.toThrow();
  });

  it.each(["published", "pending_moderation", "hidden", "archived"])(
    "returns 409 for status %s",
    (status) => {
      const error = catchError(() =>
        assertPublishable({ status, title: "Мій принт", canvas })
      );
      expect(error.status).toBe(409);
      expect(error.code).toBe("CONFLICT");
    }
  );

  it.each([null, "", "  ", "ab", "x".repeat(61)])(
    "returns 422 for the title %j",
    (title) => {
      const error = catchError(() =>
        assertPublishable({ status: "draft", title, canvas })
      );
      expect(error.status).toBe(422);
      expect(error.details?.[0]?.field).toBe("title");
    }
  );

  it("accepts titles on the 3 and 60 character boundaries", () => {
    expect(() =>
      assertPublishable({ status: "draft", title: "abc", canvas })
    ).not.toThrow();
    expect(() =>
      assertPublishable({ status: "draft", title: "x".repeat(60), canvas })
    ).not.toThrow();
  });

  it("returns 422 for an empty canvas", () => {
    const error = catchError(() =>
      assertPublishable({ status: "draft", title: "Мій принт", canvas: { objects: [] } })
    );
    expect(error.status).toBe(422);
    expect(error.details?.[0]?.field).toBe("canvas");
  });
});

describe("fork helpers", () => {
  it("allows forking only published designs", () => {
    expect(isForkable("published")).toBe(true);
    for (const status of ["draft", "pending_moderation", "rejected", "hidden", "archived"]) {
      expect(isForkable(status)).toBe(false);
    }
  });

  it("marks the title as a copy and keeps it within 60 characters", () => {
    expect(forkedTitle("Кіт")).toBe("Копія: Кіт");
    expect(forkedTitle(null)).toBeNull();
    expect(forkedTitle("x".repeat(60))).toHaveLength(60);
  });
});

describe("version numbering and roles", () => {
  it("starts at 1 and continues after the highest number", () => {
    expect(nextVersionNumber([])).toBe(1);
    expect(nextVersionNumber([1, 2, 3])).toBe(4);
    expect(nextVersionNumber([1, 5, 2])).toBe(6);
  });

  it("recognises staff roles", () => {
    expect(staffRole("moderator")).toBe(true);
    expect(staffRole("admin")).toBe(true);
    expect(staffRole("super_admin")).toBe(true);
    expect(staffRole("customer")).toBe(false);
  });
});
