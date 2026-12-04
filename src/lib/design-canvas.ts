const FONTS = new Set(["inter", "montserrat", "pt_serif", "bitter", "caveat"]);
const TYPES = new Set(["image", "textbox", "shape", "rect", "circle", "triangle", "line", "path"]);

interface CanvasObject {
  type?: string;
  fileId?: string;
  fontFamily?: string;
  [key: string]: unknown;
}

export interface CanvasInput {
  version?: string;
  unit?: string;
  printAreaId?: string;
  widthMm?: number;
  heightMm?: number;
  pxPerMm?: number;
  objects?: CanvasObject[];
}

export interface PrintAreaInput {
  id: string;
  widthMm: number;
  heightMm: number;
}

export function validateCanvas(
  canvas: CanvasInput,
  area: PrintAreaInput
): string[] {
  const errors: string[] = [];

  if (canvas.version !== "fabric@6") errors.push("canvas.version must be fabric@6");
  if (canvas.unit !== "px") errors.push("canvas.unit must be px");
  if (canvas.printAreaId !== area.id) errors.push("canvas.printAreaId does not match");
  if (Math.abs(Number(canvas.widthMm) - area.widthMm) > 0.01) {
    errors.push("canvas.widthMm does not match the print area");
  }
  if (Math.abs(Number(canvas.heightMm) - area.heightMm) > 0.01) {
    errors.push("canvas.heightMm does not match the print area");
  }
  if (!Number.isFinite(canvas.pxPerMm) || Number(canvas.pxPerMm) <= 0) {
    errors.push("canvas.pxPerMm must be positive");
  }

  const objects = Array.isArray(canvas.objects) ? canvas.objects : [];
  if (objects.length < 1) errors.push("canvas needs at least one object");
  if (objects.length > 20) errors.push("canvas supports at most 20 objects");

  for (const [index, object] of objects.entries()) {
    const type = String(object.type ?? "").toLowerCase();
    if (!type || !TYPES.has(type)) {
      errors.push(`objects[${index}].type is unsupported`);
    }
    if (type === "image" && !object.fileId) {
      errors.push(`objects[${index}].fileId is required for images`);
    }
    if (type === "textbox") {
      const font = String(object.fontFamily ?? "").toLowerCase();
      if (!FONTS.has(font)) errors.push(`objects[${index}].fontFamily is not allowed`);
    }
  }

  return errors;
}
