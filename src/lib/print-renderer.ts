// PrintRenderer (STUBS.md, розд. 3): готує файли друку для позицій замовлення.
//
// Stub: бере превʼю версії дизайну (PNG) або малює плейсхолдер за розміром
// зони друку, дзеркалить по горизонталі й створює print_files зі статусом
// `ready`. Без CMYK, bleed і формату друкарні, свідомо: письмового формату
// партнера немає. Справжній воркер (Fabric.js + node-canvas) підставляє іншу
// реалізацію PrintStore/рендеру, а контракт API не змінюється.
//
// Логіка не знає про Supabase: вона працює через PrintStore. Тому послідовність
// "що створюється й за яких помилок" перевіряється unit-тестами на пам'яті.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fromBase64, toBase64 } from "./base64";
import { errorText, type PrintFileKind } from "./print-queue";
import { isPng, mirrorPng, placeholderPng, pngHeader } from "./png-mirror";

export interface RenderItem {
  orderItemId: string;
  designVersionId: string;
  previewFileId: string | null;
  areaWidthMm: number;
  areaHeightMm: number;
}

export interface StoredFile {
  id: string;
  status: string;
  mimeType: string;
  sizeBytes: number;
  bytes: Uint8Array | null;
}

export interface NewStoredFile {
  originalName: string;
  mimeType: string;
  bytes: Uint8Array;
  widthPx: number | null;
  heightPx: number | null;
  dpi: number | null;
}

export interface PrintFileWrite {
  orderItemId: string;
  printJobId: string | null;
  kind: PrintFileKind;
  personalizationIndex: number;
  personalizedName: string | null;
  fileId: string | null;
  status: "ready" | "failed";
  error: string | null;
}

export interface PrintStore {
  loadRenderItems(orderId: string): Promise<RenderItem[]>;
  loadPrintFiles(orderItemId: string): Promise<PrintFileState[]>;
  readFile(fileId: string): Promise<StoredFile | null>;
  saveFile(file: NewStoredFile): Promise<string>;
  upsertPrintFile(write: PrintFileWrite): Promise<void>;
}

export interface PrintFileState {
  kind: "direct" | "mirrored";
  fileId: string | null;
  status: string;
}

const PLACEHOLDER_WIDTH_PX = 600;
const PLACEHOLDER_DPI = 300;

export interface MirroredFile {
  fileId: string;
  bytes: Uint8Array;
}

/**
 * Дзеркальна копія PNG-файлу як новий запис у files. Кидає PngUnsupportedError,
 * якщо файл не PNG, завеликий або має нетипову глибину кольору.
 */
export async function createMirroredFile(
  store: PrintStore,
  source: { bytes: Uint8Array; originalName: string; dpi: number | null }
): Promise<MirroredFile> {
  const bytes = mirrorPng(source.bytes);
  const header = pngHeader(bytes);
  const fileId = await store.saveFile({
    originalName: `mirrored-${source.originalName}`,
    mimeType: "image/png",
    bytes,
    widthPx: header?.width ?? null,
    heightPx: header?.height ?? null,
    dpi: source.dpi
  });
  return { fileId, bytes };
}

export interface RenderResult {
  rendered: number;
  failures: { orderItemId: string; error: string }[];
}

/**
 * Створює direct і mirrored файл друку для кожної позиції замовлення з дизайном.
 * Помилка однієї позиції не зупиняє решту: для неї пишеться print_file зі
 * статусом `failed` і текстом помилки, а у відповіді вона потрапляє в `failures`.
 * Уже готові файли не перезаписуються: адмін може завантажити свій файл, і ретрай
 * job не замінить його плейсхолдером. Ретрай оновлює лише відсутні й невдалі рядки.
 */
export async function renderOrderPrintFiles(
  store: PrintStore,
  orderId: string,
  printJobId: string
): Promise<RenderResult> {
  const items = await store.loadRenderItems(orderId);
  const result: RenderResult = { rendered: 0, failures: [] };

  for (const item of items) {
    const existing = await store.loadPrintFiles(item.orderItemId);
    const readyKinds = new Set(
      existing.filter((file) => file.status === "ready" && file.fileId).map((file) => file.kind)
    );

    try {
      let directFileId: string;
      let directBytes: Uint8Array;
      const preview = item.previewFileId ? await store.readFile(item.previewFileId) : null;

      if (readyKinds.has("direct")) {
        const existingDirect = existing.find((file) => file.kind === "direct")!;
        const stored = await store.readFile(existingDirect.fileId!);
        if (!stored?.bytes) throw new Error("Не вдалося прочитати наявний файл друку");
        directFileId = existingDirect.fileId!;
        directBytes = stored.bytes;
      } else if (preview && preview.status === "ready" && preview.bytes && isPng(preview.bytes)) {
        directFileId = preview.id;
        directBytes = preview.bytes;
      } else {
        const height = (PLACEHOLDER_WIDTH_PX * item.areaHeightMm) / item.areaWidthMm;
        directBytes = placeholderPng(PLACEHOLDER_WIDTH_PX, height, PLACEHOLDER_DPI);
        const header = pngHeader(directBytes);
        directFileId = await store.saveFile({
          originalName: `print-${item.orderItemId}.png`,
          mimeType: "image/png",
          bytes: directBytes,
          widthPx: header?.width ?? null,
          heightPx: header?.height ?? null,
          dpi: PLACEHOLDER_DPI
        });
      }

      if (!readyKinds.has("mirrored")) {
        const mirrored = await createMirroredFile(store, {
          bytes: directBytes,
          originalName: `print-${item.orderItemId}.png`,
          dpi: preview ? null : PLACEHOLDER_DPI
        });
        await store.upsertPrintFile({
          orderItemId: item.orderItemId,
          printJobId,
          kind: "mirrored",
          personalizationIndex: 0,
          personalizedName: null,
          fileId: mirrored.fileId,
          status: "ready",
          error: null
        });
      }

      if (!readyKinds.has("direct")) {
        await store.upsertPrintFile({
          orderItemId: item.orderItemId,
          printJobId,
          kind: "direct",
          personalizationIndex: 0,
          personalizedName: null,
          fileId: directFileId,
          status: "ready",
          error: null
        });
      }
      result.rendered += 1;
    } catch (error) {
      const message = errorText(error);
      result.failures.push({ orderItemId: item.orderItemId, error: message });
      for (const kind of ["direct", "mirrored"] as const) {
        if (readyKinds.has(kind)) continue;
        await store.upsertPrintFile({
          orderItemId: item.orderItemId,
          printJobId,
          kind,
          personalizationIndex: 0,
          personalizedName: null,
          fileId: null,
          status: "failed",
          error: message
        });
      }
    }
  }

  return result;
}

/** Текст `last_error` для job за результатом рендеру; null, якщо все добре. */
export function jobFailureMessage(result: RenderResult): string | null {
  if (result.failures.length === 0) return null;
  const first = result.failures[0]!;
  const rest = result.failures.length - 1;
  return errorText(`Позиція ${first.orderItemId}: ${first.error}${rest > 0 ? ` (і ще ${rest})` : ""}`);
}

// --- Реалізація на Supabase ------------------------------------------------------

export function supabasePrintStore(admin: SupabaseClient, ownerId: string): PrintStore {
  return {
    // Три прості запити замість вкладеного вибору через складений FK
    // (print_area_id, base_product_id): так не залежимо від того, як PostgREST
    // назве звʼязок.
    async loadRenderItems(orderId) {
      const { data: items, error } = await admin
        .from("order_items")
        .select("id,design_version_id")
        .eq("order_id", orderId)
        .not("design_version_id", "is", null)
        .order("position", { ascending: true });
      if (error) throw new Error(`Не вдалося завантажити позиції: ${error.message}`);
      const rows = (items ?? []) as { id: string; design_version_id: string }[];
      if (rows.length === 0) return [];

      const versionIds = [...new Set(rows.map((row) => row.design_version_id))];
      const { data: versions, error: versionError } = await admin
        .from("design_versions")
        .select("id,preview_file_id,print_area_id")
        .in("id", versionIds);
      if (versionError) throw new Error(`Не вдалося завантажити версії: ${versionError.message}`);
      const versionRows = (versions ?? []) as {
        id: string;
        preview_file_id: string | null;
        print_area_id: string;
      }[];

      const areaIds = [...new Set(versionRows.map((row) => row.print_area_id))];
      const { data: areas, error: areaError } = await admin
        .from("print_areas")
        .select("id,width_mm,height_mm")
        .in("id", areaIds);
      if (areaError) throw new Error(`Не вдалося завантажити зони друку: ${areaError.message}`);
      const areaById = new Map(
        ((areas ?? []) as { id: string; width_mm: number | string; height_mm: number | string }[]).map(
          (area) => [area.id, area] as const
        )
      );
      const versionById = new Map(versionRows.map((row) => [row.id, row] as const));

      return rows.flatMap((row) => {
        const version = versionById.get(row.design_version_id);
        const area = version ? areaById.get(version.print_area_id) : undefined;
        if (!version || !area) return [];
        return [
          {
            orderItemId: row.id,
            designVersionId: row.design_version_id,
            previewFileId: version.preview_file_id,
            areaWidthMm: Number(area.width_mm),
            areaHeightMm: Number(area.height_mm)
          }
        ];
      });
    },

    async loadPrintFiles(orderItemId) {
      const { data, error } = await admin
        .from("print_files")
        .select("kind,status,file_id")
        .eq("order_item_id", orderItemId)
        .eq("personalization_index", 0);
      if (error) throw new Error(`Не вдалося завантажити файли друку: ${error.message}`);
      return ((data ?? []) as { kind: "direct" | "mirrored"; status: string; file_id: string | null }[]).map(
        (row) => ({ kind: row.kind, status: row.status, fileId: row.file_id })
      );
    },

    async readFile(fileId) {
      const { data, error } = await admin
        .from("files")
        .select("id,status,mime_type,size_bytes,metadata")
        .eq("id", fileId)
        .maybeSingle();
      if (error) throw new Error(`Не вдалося прочитати файл: ${error.message}`);
      if (!data) return null;
      const row = data as {
        id: string;
        status: string;
        mime_type: string;
        size_bytes: number;
        metadata: { dataBase64?: string } | null;
      };
      return {
        id: row.id,
        status: row.status,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes),
        bytes: row.metadata?.dataBase64 ? fromBase64(row.metadata.dataBase64) : null
      };
    },

    async saveFile(file) {
      const id = crypto.randomUUID();
      // shortcut: як і в uploads, байти лежать у files.metadata, доки немає
      // bucket Supabase Storage (STUBS.md, 5.1).
      const { error } = await admin.from("files").insert({
        id,
        owner_id: ownerId,
        kind: "print_file",
        status: "ready",
        visibility: "private",
        bucket: "db",
        storage_path: id,
        original_name: file.originalName,
        mime_type: file.mimeType,
        size_bytes: file.bytes.length,
        width_px: file.widthPx,
        height_px: file.heightPx,
        dpi: file.dpi,
        metadata: { dataBase64: toBase64(file.bytes) },
        ready_at: new Date().toISOString()
      });
      if (error) throw new Error(`Не вдалося зберегти файл: ${error.message}`);
      return id;
    },

    async upsertPrintFile(write) {
      const { error } = await admin.from("print_files").upsert(
        {
          order_item_id: write.orderItemId,
          print_job_id: write.printJobId,
          kind: write.kind,
          personalization_index: write.personalizationIndex,
          personalized_name: write.personalizedName,
          file_id: write.fileId,
          status: write.status,
          error: write.error,
          updated_at: new Date().toISOString()
        },
        { onConflict: "order_item_id,kind,personalization_index" }
      );
      if (error) throw new Error(`Не вдалося записати файл друку: ${error.message}`);
    }
  };
}
