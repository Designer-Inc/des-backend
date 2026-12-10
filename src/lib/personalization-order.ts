import { findTextElement, type TextElement } from "./personalization-fit";

export interface OrderListRow {
  id: string;
  user_id: string;
  row_count: number;
  status: string;
}

export interface PersonalizationLine {
  quantity: number;
  personalizationListId?: string | null;
  personalizationTextElementId?: string | null;
}

/**
 * Перевірка рядка кошика зі списком імен (FR-30): список чужий або невідомий,
 * має помилки, його кількість не збігається з кількістю товару, або текстового
 * елемента немає в дизайні. Повертає причину для PERSONALIZATION_MISMATCH.
 * `canvas` це полотно дизайну рядка (або null, якщо дизайну немає).
 */
export function personalizationMismatch(
  line: PersonalizationLine,
  list: OrderListRow | null,
  userId: string | null,
  canvas: { objects?: TextElement[] } | null
): string | null {
  if (!line.personalizationListId) return null;

  if (!userId || !list || list.user_id !== userId) {
    return "Список імен не знайдено";
  }
  if (list.status !== "parsed") {
    return "Список імен містить помилки: виправте файл і завантажте знову";
  }
  if (list.row_count !== line.quantity) {
    return `Кількість імен (${list.row_count}) має дорівнювати кількості товару (${line.quantity})`;
  }
  if (!line.personalizationTextElementId) {
    return "Оберіть текстовий елемент для імен";
  }
  if (!findTextElement(canvas, line.personalizationTextElementId)) {
    return "Текстового елемента для імен немає в дизайні";
  }
  return null;
}
