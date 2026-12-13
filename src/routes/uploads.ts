import { Hono } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AppEnv } from "../env";
import { fromBase64, toBase64 } from "../lib/base64";
import { getBearerToken } from "../lib/bearer";
import { AppError } from "../lib/errors";
import { canReadFile, isPublicFile, visibilityForKind } from "../lib/file-access";
import { fileUrl } from "../lib/file-url";
import { imageSize, sniffMime, unsafeSvgReason } from "../lib/image-file";
import { detectListFormat, LIST_MIME_TYPES } from "../lib/personalization";
import { adminClient, anonClient } from "../lib/supabase";
import { loadUserProfile } from "../lib/user";
import { parseJson } from "../lib/validation";
import { requireAuth } from "../middleware/auth";
import { consume } from "../middleware/rate-limit";

const MAX_ARTWORK = 20 * 1024 * 1024;
const MAX_VECTOR = 50 * 1024 * 1024;
const MAX_LIST = 5 * 1024 * 1024;
const MAX_PRINT = 200 * 1024 * 1024;
const MAX_OTHER = 20 * 1024 * 1024;

const uploadSchema = z.object({
  kind: z.enum([
    "artwork",
    "vector",
    "brand_asset",
    "personalization_list",
    "print_file",
    "product_image",
    "preview",
    "avatar"
  ]),
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(100),
  sizeBytes: z.number().int().min(1).max(200 * 1024 * 1024)
});

const filesQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  kind: z
    .enum([
      "artwork",
      "vector",
      "brand_asset",
      "personalization_list",
      "print_file",
      "product_image",
      "preview",
      "avatar"
    ])
    .optional()
});

interface FileRow {
  id: string;
  owner_id: string | null;
  kind: string;
  status: string;
  visibility: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  width_px: number | null;
  height_px: number | null;
  dpi: number | null;
  checksum_sha256: string | null;
  metadata: { dataBase64?: string };
  locked_at: string | null;
  created_at: string;
}

export function maxBytes(kind: string): number {
  if (kind === "artwork") return MAX_ARTWORK;
  if (kind === "vector") return MAX_VECTOR;
  if (kind === "personalization_list") return MAX_LIST;
  if (kind === "print_file") return MAX_PRINT;
  return MAX_OTHER;
}

function allowedMime(kind: string, mime: string): boolean {
  if (kind === "personalization_list") return LIST_MIME_TYPES.includes(mime);
  if (kind === "artwork") return ["image/png", "image/jpeg", "image/svg+xml"].includes(mime);
  if (kind === "vector") {
    return [
      "application/pdf",
      "application/postscript",
      "application/illustrator",
      "application/eps"
    ].includes(mime);
  }
  if (kind === "avatar") return mime.startsWith("image/");
  return mime.startsWith("image/") || mime === "application/pdf";
}

/**
 * `filename` мусить бути ASCII (ByteString), інакше `Response` кидає TypeError
 * на кирилиці. Повне ім'я передаємо через RFC 5987 `filename*`.
 */
export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").trim() || "download";
  let encoded: string;
  try {
    encoded = encodeURIComponent(name).replace(
      /[!'()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
    );
  } catch {
    // Lone surrogates are not encodable; the ASCII fallback is still valid.
    encoded = encodeURIComponent(fallback);
  }
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function mapFile(env: AppEnv["Bindings"], row: FileRow) {  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    visibility: row.visibility,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    widthPx: row.width_px,
    heightPx: row.height_px,
    dpi: row.dpi,
    checksumSha256: row.checksum_sha256,
    url: row.status === "ready" ? fileUrl(row.id) : null,
    urlExpiresAt:
      row.status === "ready" ? new Date(Date.now() + 60 * 60 * 1000).toISOString() : null,
    lockedAt: row.locked_at,
    createdAt: row.created_at
  };
}

async function loadFile(
  admin: SupabaseClient,
  id: string
): Promise<FileRow | null> {
  const { data, error } = await admin
    .from("files")
    .select(
      "id,owner_id,kind,status,visibility,original_name,mime_type,size_bytes,width_px,height_px,dpi,checksum_sha256,metadata,locked_at,created_at"
    )
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("Failed to load file", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load file");
  }
  return (data as unknown as FileRow | null) ?? null;
}

const FILE_COLUMNS =
  "id,owner_id,kind,status,visibility,original_name,mime_type,size_bytes,width_px,height_px,dpi,checksum_sha256,metadata,locked_at,created_at";

export const uploads = new Hono<AppEnv>();

uploads.post("/uploads", requireAuth, async (c) => {
  const body = await parseJson(c, uploadSchema);
  const user = c.get("user");

  if (!consume(`upload:${user.id}`, 20, 3600)) {
    c.header("Retry-After", "3600");
    throw new AppError(429, "RATE_LIMITED", "Забагато завантажень. Спробуйте пізніше");
  }
  if (body.sizeBytes > maxBytes(body.kind)) {
    throw new AppError(413, "PAYLOAD_TOO_LARGE", "Файл завеликий для цього типу");
  }
  if (!allowedMime(body.kind, body.mimeType)) {
    throw new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Цей формат не підтримується");
  }

  const admin = adminClient(c.env);
  const id = crypto.randomUUID();
  const { error } = await admin.from("files").insert({
    id,
    owner_id: user.id,
    kind: body.kind,
    status: "pending",
    visibility: visibilityForKind(body.kind),
    bucket: "db",
    storage_path: id,
    original_name: body.filename,
    mime_type: body.mimeType,
    size_bytes: body.sizeBytes
  });

  if (error) {
    console.error("Failed to create upload ticket", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create upload");
  }

  return c.json(
    {
      uploadId: id,
      fileId: id,
      uploadUrl: `/api/uploads/${id}/binary`,
      method: "PUT",
      headers: { "content-type": body.mimeType },
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    },
    201
  );
});

uploads.get("/uploads/:uploadId", requireAuth, async (c) => {
  const user = c.get("user");
  const file = await loadFile(adminClient(c.env), c.req.param("uploadId"));
  // Чужі й видалені завантаження виглядають як неіснуючі.
  if (!file || file.owner_id !== user.id || file.status === "deleted") {
    throw new AppError(404, "NOT_FOUND", "Завантаження не знайдено");
  }
  return c.json(mapFile(c.env, file));
});

uploads.put("/uploads/:uploadId/binary", async (c) => {
  const admin = adminClient(c.env);
  const file = await loadFile(admin, c.req.param("uploadId"));
  if (!file || file.status !== "pending") {
    throw new AppError(404, "NOT_FOUND", "Завантаження не знайдено");
  }

  const buffer = await c.req.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Порожній файл");
  }
  if (bytes.length > maxBytes(file.kind)) {
    throw new AppError(413, "PAYLOAD_TOO_LARGE", "Файл завеликий");
  }

  // shortcut: demo bytes live in files.metadata until a Supabase Storage
  // bucket and CDN are provisioned; replace with signed storage URLs then.
  const { error } = await admin
    .from("files")
    .update({ metadata: { dataBase64: toBase64(bytes) }, size_bytes: bytes.length })
    .eq("id", file.id);
  if (error) {
    console.error("Failed to store file bytes", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to store file");
  }

  return c.body(null, 204);
});

/** Список імен перевіряється за вмістом, а не за mime з клієнта: xlsx це zip, csv це текст. */
async function completeListUpload(
  env: AppEnv["Bindings"],
  admin: SupabaseClient,
  file: FileRow,
  bytes: Uint8Array
) {
  const format = detectListFormat(bytes);
  if (!format) {
    throw new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Очікується CSV або XLSX");
  }
  const mime =
    format === "xlsx"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "text/csv";

  const { data, error } = await admin
    .from("files")
    .update({
      status: "ready",
      mime_type: mime,
      size_bytes: bytes.length,
      ready_at: new Date().toISOString()
    })
    .eq("id", file.id)
    .select(FILE_COLUMNS)
    .single();
  if (error || !data) {
    console.error("Failed to complete list upload", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to complete upload");
  }
  return mapFile(env, data as unknown as FileRow);
}

uploads.post("/uploads/:uploadId/complete", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const file = await loadFile(admin, c.req.param("uploadId"));

  if (!file || file.owner_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Завантаження не знайдено");
  }
  if (file.status !== "pending") {
    return c.json(mapFile(c.env, file));
  }

  if (!file.metadata?.dataBase64) {
    throw new AppError(422, "VALIDATION_ERROR", "Файл ще не завантажено");
  }
  const bytes = fromBase64(file.metadata.dataBase64);

  if (file.kind === "personalization_list") {
    return c.json(await completeListUpload(c.env, admin, file, bytes));
  }

  const mime = sniffMime(bytes);
  if (!mime || !allowedMime(file.kind, mime)) {
    throw new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Вміст файлу не відповідає формату");
  }
  if (mime === "image/svg+xml") {
    const reason = unsafeSvgReason(new TextDecoder().decode(bytes));
    if (reason) {
      throw new AppError(422, "VALIDATION_ERROR", `SVG містить заборонений вміст: ${reason}`);
    }
  }

  const size = imageSize(bytes, mime);
  const needsDimensions = ["artwork", "avatar", "product_image", "preview"].includes(file.kind);
  if (!size && needsDimensions) {
    throw new AppError(422, "VALIDATION_ERROR", "Не вдалося визначити розміри зображення");
  }
  if (file.kind === "artwork" && size && (size.width < 1000 || size.height < 1000)) {
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Мінімальний розмір зображення 1000×1000 px"
    );
  }
  if (bytes.length > maxBytes(file.kind)) {
    throw new AppError(413, "PAYLOAD_TOO_LARGE", "Файл завеликий");
  }

  const { data: updated, error } = await admin
    .from("files")
    .update({
      status: "ready",
      mime_type: mime,
      size_bytes: bytes.length,
      width_px: size?.width ?? null,
      height_px: size?.height ?? null,
      ready_at: new Date().toISOString()
    })
    .eq("id", file.id)
    .select(
      "id,owner_id,kind,status,visibility,original_name,mime_type,size_bytes,width_px,height_px,dpi,checksum_sha256,metadata,locked_at,created_at"
    )
    .single();

  if (error || !updated) {
    console.error("Failed to complete upload", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to complete upload");
  }

  return c.json(mapFile(c.env, updated as unknown as FileRow));
});

uploads.get("/files/:fileId", async (c) => {
  const admin = adminClient(c.env);
  const file = await loadFile(admin, c.req.param("fileId"));
  if (!file || file.status !== "ready") {
    throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
  }

  let user = null;
  const publicFile = isPublicFile(file);
  if (!publicFile) {
    const token = getBearerToken(c);
    if (!token) throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
    const { data, error } = await anonClient(c.env).auth.getUser(token);
    if (error || !data.user) throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
    user = await loadUserProfile(admin, data.user.id);
  }

  if (!canReadFile(file, user)) {
    throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
  }

  if (!file.metadata?.dataBase64) {
    throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
  }
  const bytes = fromBase64(file.metadata.dataBase64);
  return new Response(bytes, {
    headers: {
      "content-type": file.mime_type,
      "cache-control": publicFile ? "public, max-age=3600" : "private, no-store",
      vary: "Authorization",
      "content-disposition": contentDisposition(file.original_name)
    }
  });
});

uploads.delete("/files/:fileId", requireAuth, async (c) => {
  const user = c.get("user");
  const admin = adminClient(c.env);
  const file = await loadFile(admin, c.req.param("fileId"));

  if (!file || file.owner_id !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Файл не знайдено");
  }
  if (file.locked_at) {
    throw new AppError(409, "CONFLICT", "Файл використовується в опублікованому дизайні");
  }

  const { error } = await admin
    .from("files")
    .update({ status: "deleted", metadata: {}, deleted_at: new Date().toISOString() })
    .eq("id", file.id);
  if (error) {
    console.error("Failed to delete file", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to delete file");
  }

  return c.body(null, 204);
});

uploads.get("/users/me/files", requireAuth, async (c) => {
  const parsed = filesQuery.safeParse(c.req.query());
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid files query");
  }
  const { page, limit, kind } = parsed.data;
  const user = c.get("user");
  const admin = adminClient(c.env);
  const from = (page - 1) * limit;

  let query = admin
    .from("files")
    .select(
      "id,owner_id,kind,status,visibility,original_name,mime_type,size_bytes,width_px,height_px,dpi,checksum_sha256,metadata,locked_at,created_at",
      { count: "exact" }
    )
    .eq("owner_id", user.id)
    .eq("status", "ready");
  if (kind) query = query.eq("kind", kind);

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  if (error) {
    console.error("Failed to list files", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to list files");
  }

  const total = count ?? 0;
  return c.json({
    items: ((data ?? []) as unknown as FileRow[]).map((row) => mapFile(c.env, row)),
    page,
    limit,
    total,
    hasMore: from + (data ?? []).length < total
  });
});
