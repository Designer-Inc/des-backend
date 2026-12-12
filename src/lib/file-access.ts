import { staffRole } from "./design-lifecycle";

const PUBLIC_KINDS = new Set(["artwork", "preview", "product_image", "avatar"]);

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
}

export interface FileAccessUser {
  id: string;
  role: string;
}

/** Публічні файли читає кожен; приватні лише власник або персонал. */
export function canReadFile(
  file: FileAccessRow,
  user: FileAccessUser | null
): boolean {
  if (file.visibility === "public") return true;
  if (!user) return false;
  return file.owner_id === user.id || staffRole(user.role);
}
