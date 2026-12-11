const FONTS = new Set(["inter", "montserrat", "pt_serif", "bitter", "caveat"]);
const TYPES = new Set(["image", "textbox", "shape", "rect", "circle", "triangle", "line", "path"]);

interface CanvasObject {
  type?: string;
  fileId?: string;
  fontFamily?: string;
  text?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  scaleX?: number;
  scaleY?: number;
  angle?: number;
  originX?: string;
  originY?: string;
  strokeWidth?: number;
  [key: string]: unknown;
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function finite(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/** Rotated bounding box of a Fabric object in canvas pixels. */
export function objectBounds(object: CanvasObject): Box | null {
  const width = Math.abs(finite(object.width, 0)) * Math.abs(finite(object.scaleX, 1));
  const height = Math.abs(finite(object.height, 0)) * Math.abs(finite(object.scaleY, 1));
  if (width <= 0 || height <= 0) return null;

  const left = finite(object.left, 0);
  const top = finite(object.top, 0);
  const originX = String(object.originX ?? "left");
  const originY = String(object.originY ?? "top");
  const centerX =
    originX === "center" ? left : originX === "right" ? left - width / 2 : left + width / 2;
  const centerY =
    originY === "center" ? top : originY === "bottom" ? top - height / 2 : top + height / 2;

  const angle = (finite(object.angle, 0) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const pad = Math.abs(finite(object.strokeWidth, 0)) / 2;
  const corners = [
    [-width / 2 - pad, -height / 2 - pad],
    [width / 2 + pad, -height / 2 - pad],
    [width / 2 + pad, height / 2 + pad],
    [-width / 2 - pad, height / 2 + pad]
  ].map(([x, y]) => ({
    x: centerX + x * cos - y * sin,
    y: centerY + x * sin + y * cos
  }));

  return {
    minX: Math.min(...corners.map((point) => point.x)),
    minY: Math.min(...corners.map((point) => point.y)),
    maxX: Math.max(...corners.map((point) => point.x)),
    maxY: Math.max(...corners.map((point) => point.y))
  };
}

/** Унікальні fileId з canvas: для блокування artwork після публікації. */
export function canvasFileIds(canvas: CanvasInput): string[] {
  const ids = (canvas.objects ?? [])
    .map((object) => object.fileId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  return [...new Set(ids)];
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
      const text = String(object.text ?? "");
      if (text.trim().length === 0) errors.push(`objects[${index}].text is empty`);
      if (text.length > 100) errors.push(`objects[${index}].text is longer than 100 characters`);
    }

    const box = objectBounds(object);
    if (box) {
      const widthPx = Number(canvas.widthMm) * Number(canvas.pxPerMm);
      const heightPx = Number(canvas.heightMm) * Number(canvas.pxPerMm);
      if (
        Number.isFinite(widthPx) &&
        Number.isFinite(heightPx) &&
        (box.minX < -0.5 || box.minY < -0.5 || box.maxX > widthPx + 0.5 || box.maxY > heightPx + 0.5)
      ) {
        errors.push(`objects[${index}] is outside the print area`);
      }
    }
  }

  return errors;
}
