import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { auditQuery, mapAuditLog, parseStats, statsQuery, LOW_STOCK_THRESHOLD } from "./admin-stats";

const sample = {
  ordersToday: 2,
  ordersMonth: 14,
  revenueMonthMinor: 1_250_000,
  aovMinor: 89_286,
  pendingModerationDesigns: 3,
  pendingModerationOrders: 1,
  printJobsQueued: 2,
  printJobsFailed: 0,
  lowStockVariants: 4,
  topProducts: [{ id: "p1", name: "Classic T-shirt", orders: 9 }],
  topDesigns: [{ id: "d1", title: "Minimal Black", orders: 5 }]
};

describe("statsQuery", () => {
  it("accepts no period, one bound or an ordered range", () => {
    expect(statsQuery.safeParse({}).success).toBe(true);
    expect(statsQuery.safeParse({ from: "2026-12-01" }).success).toBe(true);
    expect(statsQuery.safeParse({ from: "2026-12-01", to: "2026-12-01" }).success).toBe(true);
    expect(statsQuery.safeParse({ from: "2026-11-01", to: "2026-12-06" }).success).toBe(true);
  });

  it("rejects a reversed range, non-dates and impossible dates", () => {
    expect(statsQuery.safeParse({ from: "2026-12-10", to: "2026-12-01" }).success).toBe(false);
    expect(statsQuery.safeParse({ from: "yesterday" }).success).toBe(false);
    expect(statsQuery.safeParse({ from: "2026-12-01T10:00:00Z" }).success).toBe(false);
    expect(statsQuery.safeParse({ to: "2026-02-30" }).success).toBe(false);
    expect(statsQuery.safeParse({ to: "2026-13-01" }).success).toBe(false);
  });
});

describe("parseStats", () => {
  it("passes a contract-shaped result through", () => {
    expect(parseStats(sample)).toEqual(sample);
  });

  it("fails loudly when the SQL function drifts from the contract", () => {
    const { aovMinor: _omit, ...broken } = sample;
    expect(() => parseStats(broken)).toThrow(AppError);
    expect(() => parseStats({ ...sample, topProducts: "none" })).toThrow(AppError);
    expect(() => parseStats(null)).toThrow(AppError);
    expect(() => parseStats({ ...sample, ordersToday: 1.5 })).toThrow(AppError);
  });

  it("keeps the low stock threshold in one place", () => {
    expect(LOW_STOCK_THRESHOLD).toBe(5);
  });
});

describe("auditQuery", () => {
  it("has defaults and validates filters", () => {
    expect(auditQuery.parse({})).toEqual({ page: 1, limit: 20 });
    expect(auditQuery.parse({ entityType: "user", from: "2026-12-01T00:00:00Z", page: "2" })).toMatchObject({
      entityType: "user",
      page: 2
    });
    expect(auditQuery.safeParse({ actorId: "nope" }).success).toBe(false);
    expect(auditQuery.safeParse({ from: "not a date" }).success).toBe(false);
    expect(auditQuery.safeParse({ limit: "0" }).success).toBe(false);
  });
});

describe("mapAuditLog", () => {
  const row = {
    id: "a1",
    action: "user.block",
    entity_type: "user",
    entity_id: "u1",
    before: { status: "active" },
    after: { status: "blocked", reason: "spam" },
    created_at: "2026-12-06T10:00:00Z",
    actor: { id: "adm", full_name: "Адмін", avatar_file_id: null }
  };

  it("maps actor and payloads", () => {
    expect(mapAuditLog(row)).toEqual({
      id: "a1",
      actor: { id: "adm", fullName: "Адмін", avatarUrl: null },
      action: "user.block",
      entityType: "user",
      entityId: "u1",
      before: { status: "active" },
      after: { status: "blocked", reason: "spam" },
      createdAt: "2026-12-06T10:00:00Z"
    });
  });

  it("handles a deleted actor and an avatar", () => {
    expect(mapAuditLog({ ...row, actor: null }).actor).toBeNull();
    expect(mapAuditLog({ ...row, actor: { id: "x", full_name: "Y", avatar_file_id: "f1" } }).actor?.avatarUrl).toBe("/api/files/f1");
  });
});
