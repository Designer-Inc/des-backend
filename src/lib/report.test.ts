import { describe, expect, it } from "vitest";
import { mapReport, type ReportRow } from "./report";

const row: ReportRow = {
  id: "11111111-1111-4111-8111-111111111111",
  design_id: "22222222-2222-4222-8222-222222222222",
  reporter_id: "33333333-3333-4333-8333-333333333333",
  reason: "copyright",
  details: "Чужий логотип",
  status: "open",
  resolution_action: "none",
  resolution_note: null,
  created_at: "2026-12-06T10:00:00Z",
  resolved_at: null
};

describe("mapReport", () => {
  it("builds the Report shape from the OpenAPI contract", () => {
    expect(mapReport(row, { designTitle: "Кіт", reporterName: "Олена" })).toEqual({
      id: row.id,
      designId: row.design_id,
      designTitle: "Кіт",
      reporter: { id: row.reporter_id, fullName: "Олена", avatarUrl: null },
      reason: "copyright",
      details: "Чужий логотип",
      status: "open",
      resolutionAction: "none",
      resolutionNote: null,
      createdAt: "2026-12-06T10:00:00Z",
      resolvedAt: null
    });
  });

  it("falls back to an empty title when the design has none", () => {
    expect(mapReport(row, { designTitle: null, reporterName: "Олена" }).designTitle).toBe("");
  });
});
