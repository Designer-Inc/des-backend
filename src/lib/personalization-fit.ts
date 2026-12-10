import fontkit from "@pdf-lib/fontkit";
import { fontConfig, type FontConfig } from "../config/fonts";

/** Мінімальний розмір шрифту для друку, FR-31. */
export const MIN_FONT_SIZE_PT = 8;
const MM_PER_INCH = 25.4;
const PT_PER_INCH = 72;

export interface FontRequest {
  family: string;
  weight: number;
  italic: boolean;
}

/** Повертає ширину рядка в «em» (1 = розмір шрифту) без урахування charSpacing. */
export type TextMeasurer = (text: string, font: FontRequest) => Promise<number>;

export interface TextElement {
  id?: string;
  type?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number | string;
  fontStyle?: string;
  charSpacing?: number;
  padding?: number;
  width?: number;
  scaleX?: number;
  scaleY?: number;
  [key: string]: unknown;
}

export interface FitResult {
  fits: boolean;
  longestName: string;
  recommendedFontSizePt: number;
  overflowNames: string[];
  message?: string;
}

export function pxToPt(px: number, pxPerMm: number): number {
  return ((px / pxPerMm) * PT_PER_INCH) / MM_PER_INCH;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function weightOf(value: number | string | undefined): number {
  if (value === "bold") return 700;
  const number = Number(value);
  return Number.isFinite(number) && number >= 600 ? 700 : 400;
}

export function findTextElement(
  canvas: { objects?: TextElement[] } | null | undefined,
  textElementId: string
): TextElement | null {
  const objects = Array.isArray(canvas?.objects) ? canvas.objects : [];
  const found = objects.find(
    (object) =>
      object &&
      String(object.type ?? "").toLowerCase() === "textbox" &&
      object.id === textElementId
  );
  return found ?? null;
}

/** Ширина найдовшого в пікселях canvas, коли весь текст стоїть в один рядок. */
function lineWidthPx(widthEm: number, length: number, element: TextElement): number {
  const fontSize = Number(element.fontSize);
  const spacing = ((Number(element.charSpacing) || 0) / 1000) * fontSize;
  // charSpacing у Fabric додається після кожного символу.
  return widthEm * fontSize + spacing * length;
}

/**
 * Перевіряє, чи вміщуються всі імена в текстовий елемент в один рядок.
 * Ім'я з пробілами могло б переноситись, але для іменних списків перенос
 * розбиває напис, тому норма це одна лінія за шириною елемента.
 * Масштаб scaleX однаково змінює і ширину елемента, і текст, тому в порівнянні скорочується.
 */
export async function checkNamesFit(
  names: readonly string[],
  element: TextElement,
  pxPerMm: number,
  measure: TextMeasurer
): Promise<FitResult> {
  const fontSize = Number(element.fontSize);
  const boxWidth = Number(element.width);
  if (!Number.isFinite(fontSize) || fontSize <= 0 || !Number.isFinite(boxWidth) || boxWidth <= 0) {
    throw new Error("TEXT_ELEMENT_GEOMETRY");
  }
  if (!Number.isFinite(pxPerMm) || pxPerMm <= 0) throw new Error("TEXT_ELEMENT_GEOMETRY");

  const font: FontRequest = {
    family: String(element.fontFamily ?? "").toLowerCase(),
    weight: weightOf(element.fontWeight),
    italic: String(element.fontStyle ?? "normal").toLowerCase() === "italic"
  };
  const padding = Math.max(0, Number(element.padding) || 0);
  const available = boxWidth - 2 * padding;
  if (available <= 0) throw new Error("TEXT_ELEMENT_GEOMETRY");

  let longestName = names[0] ?? "";
  let longestWidth = -1;
  const overflowNames: string[] = [];

  for (const name of names) {
    const width = lineWidthPx(await measure(name, font), [...name].length, element);
    if (width > longestWidth) {
      longestWidth = width;
      longestName = name;
    }
    if (width > available + 0.01) overflowNames.push(name);
  }

  const currentPt = pxToPt(fontSize * (Number(element.scaleY) || 1), pxPerMm);
  const fits = overflowNames.length === 0;
  // Ширина лінійно залежить від кегля, тому достатньо пропорції.
  const ideal = fits ? currentPt : (currentPt * available) / longestWidth;
  const recommended = Math.max(MIN_FONT_SIZE_PT, Math.floor(Math.min(ideal, currentPt) * 10) / 10);

  let message: string | undefined;
  if (!fits) {
    message =
      ideal < MIN_FONT_SIZE_PT
        ? `Ім'я «${longestName}» не вміщується навіть при ${MIN_FONT_SIZE_PT} pt: збільште текстове поле`
        : `${overflowNames.length} з ${names.length} імен не вміщуються. Зменште шрифт до ${round1(recommended)} pt`;
  }

  return {
    fits,
    longestName,
    recommendedFontSizePt: round1(recommended),
    overflowNames,
    ...(message ? { message } : {})
  };
}

// --- Вимірювання реальним шрифтом -------------------------------------------------

interface LoadedFont {
  unitsPerEm: number;
  layout(text: string): { advanceWidth: number };
}

type FontFetcher = (url: string) => Promise<Uint8Array>;

const defaultFetcher: FontFetcher = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`FONT_FETCH_${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** Шукаємо файл за вагою й нахилом; Caveat без italic падає на normal, як у renderer. */
export function pickFontFile(config: FontConfig, request: FontRequest): string {
  const exact = config.files.find(
    (file) => file.weight === request.weight && (file.style === "italic") === request.italic
  );
  const upright = config.files.find(
    (file) => file.weight === request.weight && file.style === "normal"
  );
  const file = exact ?? upright ?? config.files[0];
  if (!file) throw new Error("FONT_NOT_FOUND");
  return file.url;
}

// Файли шрифтів великі, а ізоляти Workers живуть довго: кешуємо розібрані шрифти.
const fontCache = new Map<string, Promise<LoadedFont>>();

export function createFontMeasurer(
  assetsBaseUrl: string,
  fetchFont: FontFetcher = defaultFetcher
): TextMeasurer {
  const configs = fontConfig(assetsBaseUrl);

  return async (text, request) => {
    const config = configs.find((item) => item.id === request.family);
    if (!config) throw new Error("FONT_NOT_FOUND");
    const url = pickFontFile(config, request);

    let loading = fontCache.get(url);
    if (!loading) {
      loading = fetchFont(url).then((bytes) => {
        const font = fontkit.create(bytes) as unknown as LoadedFont;
        return font;
      });
      fontCache.set(url, loading);
      // Невдале завантаження не кешуємо, щоб наступний запит спробував знову.
      loading.catch(() => fontCache.delete(url));
    }
    const font = await loading;
    const advance = font.layout(text).advanceWidth;
    return advance / font.unitsPerEm;
  };
}

export function clearFontCache(): void {
  fontCache.clear();
}
