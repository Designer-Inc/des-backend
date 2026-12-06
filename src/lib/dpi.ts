export interface CanvasImageObject {
  type?: string;
  fileId?: string;
  width?: number;
  scaleX?: number;
}

export interface DpiWarning {
  code: "DPI_WARNING" | "DPI_TOO_LOW";
  message: string;
  position?: number;
}

function effectiveDpi(fileWidthPx: number, printedWidthMm: number): number | null {
  if (fileWidthPx <= 0 || printedWidthMm <= 0) return null;
  return fileWidthPx / (printedWidthMm / 25.4);
}

/**
 * DPI of every image on the canvas, using the same formula as the editor
 * (PRODUCT_SPEC 5.2). Images without a known file width are skipped.
 */
export function canvasDpiWarnings(
  objects: CanvasImageObject[],
  pxPerMm: number,
  fileWidths: Map<string, number>
): DpiWarning[] {
  const warnings: DpiWarning[] = [];

  objects.forEach((object, index) => {
    if (String(object.type ?? "").toLowerCase() !== "image" || !object.fileId) return;
    const fileWidthPx = fileWidths.get(object.fileId);
    const widthPx = Number(object.width ?? 0) * Math.abs(Number(object.scaleX ?? 1));
    if (!fileWidthPx || !widthPx) return;

    const dpi = effectiveDpi(fileWidthPx, widthPx / pxPerMm);
    if (dpi === null) return;

    if (dpi < 72) {
      warnings.push({
        code: "DPI_TOO_LOW",
        message: `Зображення ${index + 1}: ${Math.round(dpi)} DPI, мінімум 72 DPI`,
        position: index
      });
    } else if (dpi < 150) {
      warnings.push({
        code: "DPI_WARNING",
        message: `Зображення ${index + 1}: ${Math.round(dpi)} DPI, рекомендовано 150 DPI`,
        position: index
      });
    }
  });

  return warnings;
}

export interface FileSize {
  widthPx: number;
  heightPx: number;
}

export interface ImageDpi {
  fileId: string;
  widthPx: number;
  heightPx: number;
  dpi: number;
}

export interface DpiInfo {
  minDpi: number;
  images: ImageDpi[];
}

/**
 * Дані для черги модерації: DPI кожного зображення на макеті та мінімальний.
 * Формула та сама, що в `canvasDpiWarnings`. Для макета без зображень
 * `minDpi` дорівнює 0, а `images` порожній.
 */
export function canvasDpiInfo(
  objects: CanvasImageObject[],
  pxPerMm: number,
  files: Map<string, FileSize>
): DpiInfo {
  const images: ImageDpi[] = [];

  for (const object of objects) {
    if (String(object.type ?? "").toLowerCase() !== "image" || !object.fileId) continue;
    const file = files.get(object.fileId);
    const printedWidthPx = Number(object.width ?? 0) * Math.abs(Number(object.scaleX ?? 1));
    if (!file || !printedWidthPx) continue;

    const dpi = effectiveDpi(file.widthPx, printedWidthPx / pxPerMm);
    if (dpi === null) continue;
    images.push({
      fileId: object.fileId,
      widthPx: file.widthPx,
      heightPx: file.heightPx,
      dpi: Math.round(dpi)
    });
  }

  return {
    minDpi: images.length === 0 ? 0 : Math.min(...images.map((image) => image.dpi)),
    images
  };
}
