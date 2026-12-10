import { describe, expect, it } from "vitest";
import {
  STALE_PROCESSING_MS,
  addPrintFileSchema,
  canRetry,
  decideEnqueue,
  errorText,
  groupPrintQueue,
  isStaleProcessing,
  mapPrintFile,
  mapPrintJob,
  mapQueueRow,
  printQueueGroupsQuery,
  printQueueQuery,
  type PrintJobRow,
  type PrintQueueRow
} from "./print-queue";

const NOW = new Date("2026-12-06T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe("decideEnqueue", () => {
  it("refuses orders that are not in production", () => {
    for (const status of ["pending_payment", "paid", "on_moderation", "ready_to_ship", "shipped", "cancelled", "refunded"]) {
      expect(decideEnqueue(status, null, NOW).action).toBe("conflict");
    }
  });

  it("creates the first job", () => {
    expect(decideEnqueue("in_production", null, NOW)).toEqual({ action: "create" });
  });

  it("runs the job that payment already queued instead of creating a second one", () => {
    expect(decideEnqueue("in_production", { status: "queued", started_at: null }, NOW)).toEqual({
      action: "run",
      reason: "queued"
    });
  });

  it("refuses while another job is processing, unless it is stale", () => {
    const fresh = { status: "processing" as const, started_at: ago(60_000) };
    expect(decideEnqueue("in_production", fresh, NOW).action).toBe("conflict");

    const stale = { status: "processing" as const, started_at: ago(STALE_PROCESSING_MS + 1000) };
    expect(decideEnqueue("in_production", stale, NOW)).toEqual({ action: "run", reason: "stale" });
  });

  it("starts a new job after ready or failed", () => {
    expect(decideEnqueue("in_production", { status: "ready", started_at: ago(1000) }, NOW).action).toBe("create");
    expect(decideEnqueue("in_production", { status: "failed", started_at: ago(1000) }, NOW).action).toBe("create");
  });
});

describe("retry rules", () => {
  it("allows failed and stale processing only", () => {
    expect(canRetry({ status: "failed", started_at: ago(1000) }, NOW)).toBe(true);
    expect(canRetry({ status: "processing", started_at: ago(STALE_PROCESSING_MS + 1) }, NOW)).toBe(true);
    expect(canRetry({ status: "processing", started_at: ago(1000) }, NOW)).toBe(false);
    expect(canRetry({ status: "queued", started_at: null }, NOW)).toBe(false);
    expect(canRetry({ status: "ready", started_at: ago(1000) }, NOW)).toBe(false);
  });

  it("treats processing without a start time as not stale", () => {
    expect(isStaleProcessing({ status: "processing", started_at: null }, NOW)).toBe(false);
  });
});

describe("errorText", () => {
  it("flattens whitespace and caps the length", () => {
    expect(errorText(new Error("line one\n  line   two"))).toBe("line one line two");
    expect(errorText("x".repeat(900))).toHaveLength(500);
    expect(errorText("")).toBe("Unknown error");
    expect(errorText(null)).toBe("null");
  });
});

describe("mapping", () => {
  it("maps a job row", () => {
    const row: PrintJobRow = {
      id: "j1",
      order_id: "o1",
      status: "failed",
      attempts: 2,
      last_error: "boom",
      queued_at: "q",
      started_at: "s",
      completed_at: "c",
      created_at: "cr"
    };
    expect(mapPrintJob(row)).toEqual({
      id: "j1",
      orderId: "o1",
      status: "failed",
      attempts: 2,
      lastError: "boom",
      queuedAt: "q",
      startedAt: "s",
      completedAt: "c",
      createdAt: "cr"
    });
  });

  const fileRow = {
    id: "f1",
    order_item_id: "i1",
    kind: "direct" as const,
    status: "ready" as const,
    personalized_name: "Анна",
    personalization_index: 2,
    file_id: "file-1",
    error: null,
    created_at: "t"
  };

  it("exposes a file URL only for ready files", () => {
    expect(mapPrintFile(fileRow, "v1")).toMatchObject({
      designVersionId: "v1",
      fileUrl: "/api/files/file-1",
      personalizedName: "Анна",
      personalizationIndex: 2
    });
    expect(mapPrintFile({ ...fileRow, status: "failed", error: "x" }, null)).toMatchObject({
      designVersionId: null,
      fileUrl: null,
      error: "x"
    });
    expect(mapPrintFile({ ...fileRow, file_id: null }, null).fileUrl).toBeNull();
  });

  it("maps a queue row and omits an unknown job status", () => {
    const row = queueRow({ print_job_status: null, preview_file_id: "p1" });
    const mapped = mapQueueRow(row);
    expect(mapped.previewUrl).toBe("/api/files/p1");
    expect(mapped.printJobStatus).toBeUndefined();
    expect(mapped).toMatchObject({ orderNumber: "ORD-1", colorName: "Black", size: "M", readyFiles: 1, totalFiles: 2 });
    expect(mapQueueRow(queueRow({ print_job_status: "ready", preview_file_id: null }))).toMatchObject({
      printJobStatus: "ready",
      previewUrl: null
    });
  });
});

function queueRow(over: Partial<PrintQueueRow> = {}): PrintQueueRow {
  return {
    order_id: "o1",
    order_number: "ORD-1",
    order_item_id: "i1",
    product_name: "T-shirt",
    variant_name: "Black / M",
    fabric_type: "cotton",
    color_name: "Black",
    size: "M",
    quantity: 3,
    design_title: "Принт",
    preview_file_id: null,
    print_job_status: "queued",
    ready_files: 1,
    total_files: 2,
    ...over
  };
}

describe("groupPrintQueue", () => {
  const rows = [
    queueRow({ order_item_id: "a", fabric_type: "cotton", color_name: "Black", size: "M" }),
    queueRow({ order_item_id: "b", fabric_type: "Cotton", color_name: "White", size: "M" }),
    queueRow({ order_item_id: "c", fabric_type: null, color_name: "Black", size: "L", product_name: "Hoodie" }),
    queueRow({ order_item_id: "d", fabric_type: "fleece", color_name: "black", size: "XL", product_name: "Hoodie" })
  ];

  it("groups by fabric, merging case and labelling missing fabric", () => {
    const groups = groupPrintQueue(rows, "fabric");
    expect(groups[0]).toEqual({ key: "cotton", label: "cotton", count: 2, orderItemIds: ["a", "b"] });
    expect(groups.map((g) => g.key).sort()).toEqual(["cotton", "fleece", "none"]);
    expect(groups.find((g) => g.key === "none")?.label).toBe("Тканину не вказано");
  });

  it("groups by color, size and product", () => {
    expect(groupPrintQueue(rows, "color")[0]).toMatchObject({ key: "black", count: 3 });
    expect(groupPrintQueue(rows, "size")[0]).toMatchObject({ key: "m", count: 2 });
    expect(groupPrintQueue(rows, "product").find((g) => g.key === "hoodie")?.orderItemIds).toEqual(["c", "d"]);
  });

  it("count always equals the number of ids, and an empty queue has no groups", () => {
    for (const group of groupPrintQueue(rows, "color")) expect(group.count).toBe(group.orderItemIds.length);
    expect(groupPrintQueue([], "fabric")).toEqual([]);
  });

  it("orders larger groups first, then by label", () => {
    const groups = groupPrintQueue(
      [queueRow({ order_item_id: "1", size: "S" }), queueRow({ order_item_id: "2", size: "L" }), queueRow({ order_item_id: "3", size: "L" })],
      "size"
    );
    expect(groups.map((g) => g.label)).toEqual(["L", "S"]);
  });
});

describe("schemas", () => {
  it("print queue query has defaults and validates filters", () => {
    expect(printQueueQuery.parse({})).toEqual({ page: 1, limit: 20 });
    expect(printQueueQuery.parse({ page: "2", limit: "50", printJobStatus: "failed", color: "Black" })).toMatchObject({
      page: 2,
      limit: 50,
      printJobStatus: "failed",
      color: "Black"
    });
    expect(printQueueQuery.safeParse({ page: "0" }).success).toBe(false);
    expect(printQueueQuery.safeParse({ limit: "101" }).success).toBe(false);
    expect(printQueueQuery.safeParse({ printJobStatus: "done" }).success).toBe(false);
  });

  it("groupBy defaults to fabric and rejects unknown values", () => {
    expect(printQueueGroupsQuery.parse({})).toEqual({ groupBy: "fabric" });
    expect(printQueueGroupsQuery.safeParse({ groupBy: "price" }).success).toBe(false);
  });

  it("add print file request", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(addPrintFileSchema.parse({ fileId: id, kind: "direct" })).toEqual({
      fileId: id,
      kind: "direct",
      personalizationIndex: 0
    });
    expect(addPrintFileSchema.safeParse({ fileId: "x", kind: "direct" }).success).toBe(false);
    expect(addPrintFileSchema.safeParse({ fileId: id, kind: "flat" }).success).toBe(false);
    expect(addPrintFileSchema.safeParse({ fileId: id, kind: "direct", personalizationIndex: -1 }).success).toBe(false);
    expect(addPrintFileSchema.safeParse({ fileId: id, kind: "mirrored", personalizedName: "" }).success).toBe(false);
  });
});
