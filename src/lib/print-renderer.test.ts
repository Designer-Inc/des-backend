import { decode, encode } from "fast-png";
import { describe, expect, it } from "vitest";
import { isPng, pngHeader } from "./png-mirror";
import {
  jobFailureMessage,
  renderOrderPrintFiles,
  type NewStoredFile,
  type PrintFileWrite,
  type PrintStore,
  type RenderItem,
  type StoredFile
} from "./print-renderer";

class MemoryStore implements PrintStore {
  files = new Map<string, StoredFile & { saved?: NewStoredFile }>();
  printFiles = new Map<string, PrintFileWrite>();
  saveCalls = 0;
  failOnSaveFor: string | null = null;
  private next = 0;

  constructor(private items: RenderItem[]) {}

  async loadRenderItems() {
    return this.items;
  }

  async loadPrintFiles(orderItemId: string) {
    return [...this.printFiles.entries()]
      .filter(([key]) => key.startsWith(`${orderItemId}/`))
      .map(([, write]) => ({ kind: write.kind, fileId: write.fileId, status: write.status }));
  }

  async readFile(fileId: string) {
    return this.files.get(fileId) ?? null;
  }

  async saveFile(file: NewStoredFile) {
    this.saveCalls += 1;
    if (this.failOnSaveFor && file.originalName.includes(this.failOnSaveFor)) {
      throw new Error("storage is down");
    }
    const id = `file-${(this.next += 1)}`;
    this.files.set(id, { id, status: "ready", mimeType: file.mimeType, sizeBytes: file.bytes.length, bytes: file.bytes, saved: file });
    return id;
  }

  async upsertPrintFile(write: PrintFileWrite) {
    this.printFiles.set(`${write.orderItemId}/${write.kind}/${write.personalizationIndex}`, write);
  }
}

const item = (id: string, over: Partial<RenderItem> = {}): RenderItem => ({
  orderItemId: id,
  designVersionId: `v-${id}`,
  previewFileId: null,
  areaWidthMm: 300,
  areaHeightMm: 450,
  ...over
});

function previewPng(width: number, height: number) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 1) data[i] = (i * 11) % 256;
  return { data, png: encode({ width, height, data, depth: 8, channels: 4 }) };
}

describe("renderOrderPrintFiles", () => {
  it("draws a placeholder sized to the print area when there is no preview", async () => {
    const store = new MemoryStore([item("i1")]);
    const result = await renderOrderPrintFiles(store, "o1", "job1");

    expect(result).toEqual({ rendered: 1, failures: [] });
    const direct = store.printFiles.get("i1/direct/0")!;
    const mirrored = store.printFiles.get("i1/mirrored/0")!;
    expect(direct).toMatchObject({ status: "ready", error: null, printJobId: "job1", personalizationIndex: 0 });
    expect(mirrored).toMatchObject({ status: "ready", error: null });
    expect(direct.fileId).not.toBe(mirrored.fileId);

    const directBytes = store.files.get(direct.fileId!)!.bytes!;
    expect(isPng(directBytes)).toBe(true);
    // 300 x 450 mm: співвідношення сторін зони друку зберігається.
    expect(pngHeader(directBytes)).toEqual({ width: 600, height: 900 });
    expect(store.files.get(direct.fileId!)!.saved).toMatchObject({ mimeType: "image/png", dpi: 300 });
  });

  it("uses the design preview as the direct file and mirrors it", async () => {
    const { data, png } = previewPng(4, 2);
    const store = new MemoryStore([item("i1", { previewFileId: "preview" })]);
    store.files.set("preview", { id: "preview", status: "ready", mimeType: "image/png", sizeBytes: png.length, bytes: png });

    await renderOrderPrintFiles(store, "o1", "job1");

    expect(store.printFiles.get("i1/direct/0")!.fileId).toBe("preview");
    const mirroredBytes = store.files.get(store.printFiles.get("i1/mirrored/0")!.fileId!)!.bytes!;
    const mirrored = decode(mirroredBytes);
    // перший піксель віддзеркаленого рядка = останній піксель оригіналу
    expect(Array.from(mirrored.data.slice(0, 4))).toEqual(Array.from(data.slice(12, 16)));
    expect(store.saveCalls).toBe(1);
  });

  it("falls back to a placeholder when the preview is not a ready PNG", async () => {
    const store = new MemoryStore([item("i1", { previewFileId: "jpeg" }), item("i2", { previewFileId: "pending" }), item("i3", { previewFileId: "gone" })]);
    store.files.set("jpeg", { id: "jpeg", status: "ready", mimeType: "image/jpeg", sizeBytes: 4, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) });
    store.files.set("pending", { id: "pending", status: "pending", mimeType: "image/png", sizeBytes: 1, bytes: previewPng(2, 2).png });

    const result = await renderOrderPrintFiles(store, "o1", "job1");

    expect(result.rendered).toBe(3);
    for (const id of ["i1", "i2", "i3"]) {
      expect(store.printFiles.get(`${id}/direct/0`)!.fileId).not.toBe(id === "i1" ? "jpeg" : "pending");
      expect(store.printFiles.get(`${id}/direct/0`)!.status).toBe("ready");
    }
  });

  it("records a failed pair for a broken item and still renders the others", async () => {
    const store = new MemoryStore([item("bad"), item("good")]);
    store.failOnSaveFor = "print-bad";

    const result = await renderOrderPrintFiles(store, "o1", "job1");

    expect(result.rendered).toBe(1);
    expect(result.failures).toEqual([{ orderItemId: "bad", error: "storage is down" }]);
    expect(store.printFiles.get("bad/direct/0")).toMatchObject({ status: "failed", fileId: null, error: "storage is down" });
    expect(store.printFiles.get("bad/mirrored/0")).toMatchObject({ status: "failed", error: "storage is down" });
    expect(store.printFiles.get("good/direct/0")!.status).toBe("ready");
    expect(jobFailureMessage(result)).toBe("Позиція bad: storage is down");
  });

  it("reports an oversized preview as a failure of that item", async () => {
    const { png } = previewPng(2, 2);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    view.setUint32(16, 5000);
    view.setUint32(20, 5000);
    const store = new MemoryStore([item("i1", { previewFileId: "huge" })]);
    store.files.set("huge", { id: "huge", status: "ready", mimeType: "image/png", sizeBytes: png.length, bytes: png });

    const result = await renderOrderPrintFiles(store, "o1", "job1");
    expect(result.failures[0]!.error).toContain("завелике");
  });

  it("keeps ready print files on a repeated run", async () => {
    const store = new MemoryStore([item("i1")]);
    await renderOrderPrintFiles(store, "o1", "job1");
    const first = store.printFiles.get("i1/direct/0")!.fileId;
    const saves = store.saveCalls;
    await renderOrderPrintFiles(store, "o1", "job2");

    expect(store.printFiles.size).toBe(2);
    expect(store.printFiles.get("i1/direct/0")!.fileId).toBe(first);
    expect(store.saveCalls).toBe(saves);
  });

  it("does not overwrite a file uploaded by an admin", async () => {
    const { png } = previewPng(2, 2);
    const store = new MemoryStore([item("i1")]);
    store.files.set("manual", { id: "manual", status: "ready", mimeType: "image/png", sizeBytes: png.length, bytes: png });
    store.printFiles.set("i1/direct/0", {
      orderItemId: "i1",
      printJobId: "job0",
      kind: "direct",
      personalizationIndex: 0,
      personalizedName: null,
      fileId: "manual",
      status: "ready",
      error: null
    });

    const result = await renderOrderPrintFiles(store, "o1", "job1");

    expect(result).toEqual({ rendered: 1, failures: [] });
    expect(store.printFiles.get("i1/direct/0")!.fileId).toBe("manual");
    expect(store.printFiles.get("i1/mirrored/0")!.status).toBe("ready");
  });

  it("keeps a ready direct file when mirroring fails", async () => {
    const { png } = previewPng(2, 2);
    const store = new MemoryStore([item("i1")]);
    store.files.set("manual", { id: "manual", status: "ready", mimeType: "image/png", sizeBytes: png.length, bytes: png });
    store.printFiles.set("i1/direct/0", {
      orderItemId: "i1",
      printJobId: "job0",
      kind: "direct",
      personalizationIndex: 0,
      personalizedName: null,
      fileId: "manual",
      status: "ready",
      error: null
    });
    store.failOnSaveFor = "mirrored";

    const result = await renderOrderPrintFiles(store, "o1", "job1");

    expect(result.failures).toHaveLength(1);
    expect(store.printFiles.get("i1/direct/0")!.fileId).toBe("manual");
    expect(store.printFiles.get("i1/mirrored/0")!.status).toBe("failed");
  });

  it("does nothing for an order without designed items", async () => {
    const store = new MemoryStore([]);
    expect(await renderOrderPrintFiles(store, "o1", "job1")).toEqual({ rendered: 0, failures: [] });
    expect(store.printFiles.size).toBe(0);
  });
});

describe("jobFailureMessage", () => {
  it("is null on success and counts the rest on several failures", () => {
    expect(jobFailureMessage({ rendered: 2, failures: [] })).toBeNull();
    expect(
      jobFailureMessage({
        rendered: 0,
        failures: [
          { orderItemId: "a", error: "one" },
          { orderItemId: "b", error: "two" },
          { orderItemId: "c", error: "three" }
        ]
      })
    ).toBe("Позиція a: one (і ще 2)");
  });
});
