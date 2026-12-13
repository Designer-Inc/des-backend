const PUBLIC_KINDS = new Set(["artwork", "preview", "product_image", "avatar"]);
const FILE_ADMIN_ROLES = new Set(["admin", "super_admin"]);

export type FileVisibility = "public" | "private";

/**
 * Artwork потрібен редактору як звичайний `<img>`, тому ці типи публічні.
 * Вектори бренду, списки імен, файли друку й рахунки лишаються приватними.
 */
export function visibilityForKind(kind: string): FileVisibility {
  return PUBLIC_KINDS.has(kind) ? "public" : "private";
}

export interface FileAccessRow {
  owner_id: string | null;
  visibility: string;
  kind: string;
}

export interface FileAccessUser {
  id: string;
  role: string;
}

/** Старі рядки могли лишитися з visibility=private; тип файлу важливіший. */
export function isPublicFile(file: Pick<FileAccessRow, "kind" | "visibility">): boolean {
  return PUBLIC_KINDS.has(file.kind) || file.visibility === "public";
}

/** Публічні файли читає кожен; приватні лише власник або адміністратор. */
export function canReadFile(
  file: FileAccessRow,
  user: FileAccessUser | null
): boolean {
  if (isPublicFile(file)) return true;
  if (!user) return false;
  return file.owner_id === user.id || FILE_ADMIN_ROLES.has(user.role);
}
