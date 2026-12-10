import { AppError } from "./errors";

export type DesignStatus =
  | "draft"
  | "pending_moderation"
  | "published"
  | "rejected"
  | "hidden"
  | "archived";

export interface PublishCandidate {
  status: string;
  title: string | null;
  canvas: { objects?: unknown[] } | null;
}

const TITLE_MIN = 3;
const TITLE_MAX = 60;

/**
 * FR-32: подати на модерацію можна лише чернетку або відхилений дизайн.
 * Уже опублікований, прихований або той, що чекає рішення, дає 409.
 * Без назви 3...60 символів або з порожнім макетом - 422.
 */
export function assertPublishable(design: PublishCandidate): void {
  if (!["draft", "rejected"].includes(design.status)) {
    throw new AppError(
      409,
      "CONFLICT",
      design.status === "published"
        ? "Дизайн уже опублікований. Щоб змінити макет, візьміть його за основу"
        : "Дизайн уже подано на модерацію або недоступний для публікації"
    );
  }

  const title = design.title?.trim() ?? "";
  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    throw new AppError(422, "VALIDATION_ERROR", "Дизайн не готовий до публікації", [
      { field: "title", message: `Назва має містити ${TITLE_MIN}...${TITLE_MAX} символів` }
    ]);
  }

  const objects = design.canvas?.objects;
  if (!Array.isArray(objects) || objects.length === 0) {
    throw new AppError(422, "VALIDATION_ERROR", "Дизайн не готовий до публікації", [
      { field: "canvas", message: "Макет порожній" }
    ]);
  }
}

/** FR-18: взяти за основу можна лише опублікований дизайн. */
export function isForkable(status: string): boolean {
  return status === "published";
}

export interface ForkSource {
  title: string | null;
  description: string | null;
  tags: string[];
}

/**
 * Копія отримує позначку в назві, щоб автор бачив походження чернетки.
 * Назва обрізається до ліміту 60 символів, бо дизайн-чернетка все одно
 * пройде перевірку заново при публікації.
 */
export function forkedTitle(title: string | null): string | null {
  if (!title) return null;
  const prefix = "Копія: ";
  const base = title.trim();
  return (prefix + base).slice(0, TITLE_MAX);
}

export function staffRole(role: string): boolean {
  return ["moderator", "admin", "super_admin"].includes(role);
}

export function nextVersionNumber(existing: number[]): number {
  return existing.length === 0 ? 1 : Math.max(...existing) + 1;
}
