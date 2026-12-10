import Papa from "papaparse";
import readXlsx from "read-excel-file/universal-single-thread";

/** Максимум імен у списку: CHECK у personalization_lists і FR-30. */
export const MAX_NAMES = 500;
/** Довше ім'я не вміститься в жодну зону друку; відсікаємо сміття на вході. */
export const MAX_NAME_LENGTH = 100;

export interface RowError {
  row: number;
  message: string;
}

export interface ParsedNames {
  names: string[];
  errors: RowError[];
  /** Скільки непорожніх імен у файлі до відсікання (для 413). */
  totalNames: number;
}

/** Дозволені mime для `kind=personalization_list`; реальний формат визначається за вмістом. */
export const LIST_MIME_TYPES = [
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
];

export type ListFormat = "csv" | "xlsx";

// Перший рядок із цими словами вважаємо заголовком таблиці, а не іменем.
const HEADER_WORDS = new Set([
  "імя",
  "імена",
  "ім'я",
  "піб",
  "прізвище",
  "name",
  "names",
  "full name",
  "fullname",
  "list"
]);

function normalizeHeader(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’ʼ`']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function isHeader(value: string): boolean {
  const normal = normalizeHeader(value);
  return HEADER_WORDS.has(normal) || HEADER_WORDS.has(normal.replace(/'/g, ""));
}

/** Прибирає керівні символи й зайві пробіли, зберігаючи кирилицю, апострофи та дефіси. */
export function cleanName(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const control = code < 32 || (code >= 127 && code <= 159);
    // Нульова ширина, BOM і word joiner.
    const invisible = (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff;
    result += control || invisible ? " " : char;
  }
  return result.replace(/\s+/g, " ").trim();
}

function cellToString(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell;
  if (typeof cell === "number" || typeof cell === "boolean") return String(cell);
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return "";
}

/**
 * Перетворює таблицю на список імен: береться перша колонка, перший рядок
 * пропускається, якщо це заголовок. Порожні рядки всередині таблиці відхиляються
 * з номерами (нумерація як у Excel, з 1); порожні рядки наприкінці ігноруються.
 */
export function namesFromRows(rows: readonly (readonly unknown[])[]): ParsedNames {
  const cells = rows.map((row) => cleanName(cellToString(row[0])));

  let last = cells.length - 1;
  while (last >= 0 && cells[last] === "") last -= 1;
  const used = cells.slice(0, last + 1);

  const names: string[] = [];
  const errors: RowError[] = [];
  let total = 0;

  used.forEach((value, index) => {
    const row = index + 1;
    if (index === 0 && isHeader(value)) return;
    if (value === "") {
      errors.push({ row, message: "Порожній рядок" });
      return;
    }
    total += 1;
    if (value.length > MAX_NAME_LENGTH) {
      errors.push({ row, message: `Ім'я довше за ${MAX_NAME_LENGTH} символів` });
      return;
    }
    names.push(value);
  });

  return { names, errors, totalNames: total };
}

export function parseCsv(text: string): ParsedNames {
  const parsed = Papa.parse<string[]>(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, {
    skipEmptyLines: false,
    delimiter: ""
  });
  // Papa віддає помилки розбору (наприклад, незакриті лапки) окремо: рядки, що вже розібрані, лишаються валідними.
  const rows = parsed.data.filter((row) => Array.isArray(row));
  return namesFromRows(rows);
}

export async function parseXlsx(bytes: Uint8Array): Promise<ParsedNames> {
  const copy = new Uint8Array(bytes);
  const rows = await readXlsx(copy.buffer as ArrayBuffer);
  const first = rows[0];
  return namesFromRows(first ? first.data : []);
}

/** XLSX це zip: починається з «PK\x03\x04». */
export function isXlsx(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Текст без нульових байтів і керівних символів, окрім табуляції та переносів (кодування перевіряє decodeCsv). */
export function isPlainText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, Math.min(bytes.length, 4096));
  for (const byte of head) {
    if (byte === 0) return false;
    if (byte < 9 || (byte > 13 && byte < 32)) return false;
  }
  return true;
}

/** Excel часто зберігає «CSV» у windows-1251: якщо це не валідний UTF-8, читаємо як 1251. */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

export function detectListFormat(bytes: Uint8Array): ListFormat | null {
  if (isXlsx(bytes)) return "xlsx";
  if (isPlainText(bytes)) return "csv";
  return null;
}

export async function parseNameList(bytes: Uint8Array): Promise<ParsedNames> {
  const format = detectListFormat(bytes);
  if (format === "xlsx") return parseXlsx(bytes);
  if (format === "csv") return parseCsv(decodeCsv(bytes));
  throw new Error("UNSUPPORTED_LIST_FORMAT");
}
