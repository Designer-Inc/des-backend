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
