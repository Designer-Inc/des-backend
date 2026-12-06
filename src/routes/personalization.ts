import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { fromBase64 } from "../lib/base64";
import { AppError } from "../lib/errors";
import {
  MAX_NAMES,
  parseNameList,
  type RowError
} from "../lib/personalization";
import {
  checkNamesFit,
  createFontMeasurer,
  findTextElement,
  type TextElement,
  type TextMeasurer
} from "../lib/personalization-fit";
import { adminClient } from "../lib/supabase";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";

const createSchema = z.object({ fileId: z.guid() });
const validateSchema = z.object({
  designId: z.guid(),
  textElementId: z.string().min(1).max(100)
});
const listIdSchema = z.guid();

const LIST_COLUMNS = "id,user_id,file_id,names,row_count,status,errors,created_at";

interface ListRow {
  id: string;
  user_id: string;
  file_id: string;
  names: string[];
  row_count: number;
  status: "parsed" | "invalid";
  errors: RowError[] | null;
  created_at: string;
}

interface FileRow {
  id: string;
  owner_id: string | null;
  kind: string;
  status: string;
  original_name: string;
  metadata: { dataBase64?: string } | null;
}

export function mapList(row: ListRow, fileName: string) {
  return {
    id: row.id,
    fileName,
    names: row.names,
    rowCount: row.row_count,
    status: row.status,
    errors: row.errors ?? [],
    createdAt: row.created_at
  };
}

function listId(raw: string): string {
  const parsed = listIdSchema.safeParse(raw);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Список не знайдено");
  return parsed.data;
}

function isStaff(role: string): boolean {
  return ["moderator", "admin", "super_admin"].includes(role);
}

async function loadList(admin: SupabaseClient, id: string): Promise<ListRow | null> {
  const { data, error } = await admin
    .from("personalization_lists")
    .select(LIST_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("Failed to load personalization list", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load list");
  }
  return (data as unknown as ListRow | null) ?? null;
}

async function fileName(admin: SupabaseClient, fileId: string): Promise<string> {
  const { data } = await admin
    .from("files")
    .select("original_name")
    .eq("id", fileId)
    .maybeSingle();
  return (data as { original_name?: string } | null)?.original_name ?? "";
}

/** Автор або співробітник; чужі списки виглядають як неіснуючі. */
async function loadVisibleList(
  admin: SupabaseClient,
  id: string,
  user: { id: string; role: string }
): Promise<ListRow> {
  const row = await loadList(admin, id);
  if (!row || (row.user_id !== user.id && !isStaff(user.role))) {
    throw new AppError(404, "NOT_FOUND", "Список не знайдено");
  }
  return row;
}

export const personalization = new Hono<AppEnv>();

personalization.post("/personalization/lists", requireAuth, async (c) => {
  const body = await parseJson(c, createSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);

  const { data, error } = await admin
    .from("files")
    .select("id,owner_id,kind,status,original_name,metadata")
    .eq("id", body.fileId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load list file", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load file");
  }
  const file = data as unknown as FileRow | null;
  if (!file || file.owner_id !== user.id || file.status === "deleted") {
    throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
  }
  if (file.kind !== "personalization_list") {
    throw new AppError(422, "VALIDATION_ERROR", "Файл не є списком персоналізації");
  }
  if (file.status !== "ready" || !file.metadata?.dataBase64) {
    throw new AppError(422, "VALIDATION_ERROR", "Завантаження ще не завершено");
  }

  let parsed;
  try {
    parsed = await parseNameList(fromBase64(file.metadata.dataBase64));
  } catch (cause) {
    console.error("Failed to parse personalization list", cause);
    throw new AppError(422, "VALIDATION_ERROR", "Не вдалося прочитати файл. Збережіть його як CSV (UTF-8) або XLSX");
  }

  if (parsed.totalNames > MAX_NAMES) {
    throw new AppError(
      413,
      "PAYLOAD_TOO_LARGE",
      `У списку ${parsed.totalNames} імен, максимум ${MAX_NAMES}`
    );
  }
  if (parsed.names.length === 0) {
    throw new AppError(422, "VALIDATION_ERROR", "У файлі немає жодного імені", parsed.errors.map((e) => ({ field: `row ${e.row}`, message: e.message })));
  }

  const { data: created, error: insertError } = await admin
    .from("personalization_lists")
    .insert({
      user_id: user.id,
      file_id: file.id,
      names: parsed.names,
      row_count: parsed.names.length,
      status: parsed.errors.length > 0 ? "invalid" : "parsed",
      errors: parsed.errors
    })
    .select(LIST_COLUMNS)
    .single();
  if (insertError || !created) {
    console.error("Failed to create personalization list", insertError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create list");
  }

  return c.json(mapList(created as unknown as ListRow, file.original_name), 201);
});

personalization.get("/personalization/lists/:listId", requireAuth, async (c) => {
  const admin = adminClient(c.env);
  const row = await loadVisibleList(admin, listId(c.req.param("listId")), c.get("user"));
  return c.json(mapList(row, await fileName(admin, row.file_id)));
});

personalization.delete("/personalization/lists/:listId", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const row = await loadList(admin, listId(c.req.param("listId")));
  if (!row || row.user_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Список не знайдено");
  }

  const { count, error: usedError } = await admin
    .from("order_items")
    .select("id", { count: "exact", head: true })
    .eq("personalization_list_id", row.id);
  if (usedError) {
    console.error("Failed to check list usage", usedError);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to check list usage");
  }
  if ((count ?? 0) > 0) {
    throw new AppError(409, "CONFLICT", "Список використано в замовленні");
  }

  const { error } = await admin.from("personalization_lists").delete().eq("id", row.id);
  if (error) {
    console.error("Failed to delete personalization list", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to delete list");
  }
  return c.body(null, 204);
});

interface DesignRow {
  id: string;
  author_id: string;
  status: string;
  canvas: { objects?: TextElement[]; pxPerMm?: number } | null;
}

/** Підміняється в тестах: у проді шрифти беруться з PUBLIC_ASSETS_BASE_URL. */
export const measurerFactory: { create: (assetsBaseUrl: string) => TextMeasurer } = {
  create: (assetsBaseUrl) => createFontMeasurer(assetsBaseUrl)
};

personalization.post("/personalization/lists/:listId/validate", requireAuth, async (c) => {
  const body = await parseJson(c, validateSchema);
  const user = c.get("user");
  const admin = adminClient(c.env);
  const list = await loadVisibleList(admin, listId(c.req.param("listId")), user);

  const { data, error } = await admin
    .from("designs")
    .select("id,author_id,status,canvas")
    .eq("id", body.designId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    console.error("Failed to load design", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load design");
  }
  const design = data as unknown as DesignRow | null;
  // Бачити дизайн можуть автор, співробітники й усі, якщо він опублікований.
  if (
    !design ||
    (design.status !== "published" && design.author_id !== user.id && !isStaff(user.role))
  ) {
    throw new AppError(404, "NOT_FOUND", "Дизайн не знайдено");
  }

  const element = findTextElement(design.canvas, body.textElementId);
  if (!element) {
    throw new AppError(422, "VALIDATION_ERROR", "Текстовий елемент не знайдено в дизайні", [
      { field: "textElementId", message: "Очікується textbox із цим id" }
    ]);
  }

  const measure = measurerFactory.create(c.env.PUBLIC_ASSETS_BASE_URL ?? "");
  try {
    const result = await checkNamesFit(
      list.names,
      element,
      Number(design.canvas?.pxPerMm),
      measure
    );
    return c.json(result);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "TEXT_ELEMENT_GEOMETRY") {
      throw new AppError(422, "VALIDATION_ERROR", "У текстового елемента немає коректних розмірів");
    }
    if (cause instanceof Error && cause.message === "FONT_NOT_FOUND") {
      throw new AppError(422, "VALIDATION_ERROR", "Шрифт текстового елемента не підтримується");
    }
    console.error("Failed to measure personalization names", cause);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to measure names");
  }
});
