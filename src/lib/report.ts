export interface ReportRow {
  id: string;
  design_id: string;
  reporter_id: string;
  reason: string;
  details: string | null;
  status: string;
  resolution_action: string;
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface ReportContext {
  designTitle: string | null;
  reporterName: string;
}

/** Форма `Report` з OpenAPI. Зберігається окремо, бо її використовують і користувачі, і модерація. */
export function mapReport(row: ReportRow, context: ReportContext) {
  return {
    id: row.id,
    designId: row.design_id,
    designTitle: context.designTitle ?? "",
    reporter: {
      id: row.reporter_id,
      fullName: context.reporterName,
      avatarUrl: null
    },
    reason: row.reason,
    details: row.details,
    status: row.status,
    resolutionAction: row.resolution_action,
    resolutionNote: row.resolution_note,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at
  };
}
