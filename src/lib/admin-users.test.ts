import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import {
  isLastAdminError,
  mapAdminUser,
  planUserUpdate,
  updateUserSchema,
  userListQuery,
  userSearchPhrase,
  type AdminUserRow
} from "./admin-users";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const target = (over: Partial<{ id: string; role: "customer" | "moderator" | "admin" | "super_admin"; status: "active" | "blocked" | "deleted" }> = {}) => ({
  id: OTHER,
  role: "customer" as const,
  status: "active" as const,
  ...over
});

describe("updateUserSchema", () => {
  it("needs a role or a status", () => {
    expect(updateUserSchema.safeParse({}).success).toBe(false);
    expect(updateUserSchema.safeParse({ reason: "spam" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: "moderator" }).success).toBe(true);
    expect(updateUserSchema.safeParse({ status: "blocked", reason: "spam" }).success).toBe(true);
  });

  it("does not let a request set the deleted status or an unknown role", () => {
    expect(updateUserSchema.safeParse({ status: "deleted" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: "owner" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ status: "blocked", reason: "x".repeat(501) }).success).toBe(false);
  });
});

describe("planUserUpdate", () => {
  it("plans a role change with an audit entry", () => {
    const plan = planUserUpdate(ME, target(), { role: "moderator" });
    expect(plan.patch).toEqual({ role: "moderator" });
    expect(plan.changes).toEqual([
      { action: "user.role_change", before: { role: "customer" }, after: { role: "moderator" } }
    ]);
  });

  it("plans block and unblock with the reason in the audit entry", () => {
    const block = planUserUpdate(ME, target(), { status: "blocked", reason: "Спам" });
    expect(block.patch).toEqual({ status: "blocked" });
    expect(block.changes).toEqual([
      { action: "user.block", before: { status: "active" }, after: { status: "blocked", reason: "Спам" } }
    ]);

    const unblock = planUserUpdate(ME, target({ status: "blocked" }), { status: "active" });
    expect(unblock.changes[0]).toMatchObject({ action: "user.unblock", after: { status: "active" } });
  });

  it("plans both changes at once as two audit entries", () => {
    const plan = planUserUpdate(ME, target(), { role: "moderator", status: "blocked" });
    expect(plan.patch).toEqual({ role: "moderator", status: "blocked" });
    expect(plan.changes.map((change) => change.action)).toEqual(["user.role_change", "user.block"]);
  });

  it("ignores values that already match, so a repeated request writes nothing", () => {
    expect(planUserUpdate(ME, target(), { role: "customer", status: "active" })).toEqual({ patch: {}, changes: [] });
  });

  it("refuses to let an admin block themselves, but allows unblocking logic for others", () => {
    expect(() => planUserUpdate(ME, target({ id: ME, role: "admin" }), { status: "blocked" })).toThrow(AppError);
    try {
      planUserUpdate(ME, target({ id: ME, role: "admin" }), { status: "blocked" });
    } catch (error) {
      expect((error as AppError).status).toBe(409);
    }
    expect(planUserUpdate(ME, target(), { status: "blocked" }).changes).toHaveLength(1);
  });

  it("does not touch deleted accounts", () => {
    expect(() => planUserUpdate(ME, target({ status: "deleted" }), { status: "active" })).toThrow(/Deleted/);
    expect(() => planUserUpdate(ME, target({ status: "deleted" }), { role: "admin" })).toThrow(AppError);
  });
});

describe("isLastAdminError", () => {
  it("recognises the database trigger message", () => {
    expect(isLastAdminError({ message: "Cannot remove the last active administrator" })).toBe(true);
    expect(isLastAdminError({ message: "duplicate key" })).toBe(false);
    expect(isLastAdminError(null)).toBe(false);
  });
});

describe("userSearchPhrase", () => {
  it("keeps dots and @ so emails can be found", () => {
    expect(userSearchPhrase("ivan.petrenko@gmail.com")).toBe("ivan.petrenko@gmail.com");
    expect(userSearchPhrase("  Іван   Петренко ")).toBe("Іван Петренко");
  });

  it("strips characters that would break the PostgREST filter or LIKE", () => {
    expect(userSearchPhrase('a,b(c)"d*e%f')).toBe("a b c d e f");
    expect(userSearchPhrase("john_doe")).toBe("john%doe");
    expect(userSearchPhrase("\\")).toBeNull();
    expect(userSearchPhrase("   ")).toBeNull();
  });
});

describe("userListQuery", () => {
  it("has defaults and validates filters", () => {
    expect(userListQuery.parse({})).toEqual({ page: 1, limit: 20 });
    expect(userListQuery.parse({ role: "admin", status: "blocked", q: "ivan" })).toMatchObject({ role: "admin", status: "blocked" });
    expect(userListQuery.safeParse({ role: "owner" }).success).toBe(false);
    expect(userListQuery.safeParse({ status: "banned" }).success).toBe(false);
    expect(userListQuery.safeParse({ limit: "101" }).success).toBe(false);
    expect(userListQuery.safeParse({ q: "x".repeat(101) }).success).toBe(false);
  });
});

describe("mapAdminUser", () => {
  const row: AdminUserRow = {
    id: OTHER,
    email: "a@b.com",
    full_name: "Анна",
    phone: null,
    role: "moderator",
    status: "active",
    locale: "uk",
    avatar_file_id: "av1",
    created_at: "2026-12-01T00:00:00Z"
  };

  it("adds permissions, avatar URL, company and counters", () => {
    const company = { userId: OTHER, companyName: "ТОВ", isVerified: false } as never;
    const dto = mapAdminUser(row, company, { orders: 3, designs: 2 });
    expect(dto).toMatchObject({
      id: OTHER,
      fullName: "Анна",
      avatarUrl: "/api/files/av1",
      ordersCount: 3,
      designsCount: 2,
      companyProfile: company,
      createdAt: "2026-12-01T00:00:00Z"
    });
    expect(dto.permissions).toContain("moderation:review");
    expect(dto.permissions).not.toContain("admin:users");
  });

  it("uses null for a missing avatar and company", () => {
    const dto = mapAdminUser({ ...row, avatar_file_id: null, role: "admin" }, null, { orders: 0, designs: 0 });
    expect(dto.avatarUrl).toBeNull();
    expect(dto.companyProfile).toBeNull();
    expect(dto.permissions).toContain("admin:users");
  });
});
