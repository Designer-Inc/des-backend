interface ImageInfo {
  width: number;
  height: number;
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.slice(0, 512)).trimStart();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
}

function isPostScript(bytes: Uint8Array): boolean {
  return new TextDecoder().decode(bytes.slice(0, 4)) === "%!PS";
}

export function sniffMime(bytes: Uint8Array): string | null {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  if (isSvg(bytes)) return "image/svg+xml";
  if (isPdf(bytes)) return "application/pdf";
  if (isPostScript(bytes)) return "application/postscript";
  return null;
}

function pngSize(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegSize(bytes: Uint8Array): ImageInfo | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1] as number;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
      return { width, height };
    }
    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function svgSize(bytes: Uint8Array): ImageInfo | null {
  const text = new TextDecoder().decode(bytes.slice(0, 8192));
  const read = (name: string): number | null => {
    const match = text.match(new RegExp(`${name}\\s*=\\s*["']([\\d.]+)`, "i"));
    return match ? Math.round(Number(match[1])) : null;
  };
  const width = read("width");
  const height = read("height");
  if (width && height) return { width, height };

  const viewBox = text.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (viewBox) {
    const parts = viewBox[1]!.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] && parts[3]) {
      return { width: Math.round(parts[2]), height: Math.round(parts[3]) };
    }
  }
  return null;
}

export function imageSize(bytes: Uint8Array, mimeType: string): ImageInfo | null {
  if (mimeType === "image/png") return pngSize(bytes);
  if (mimeType === "image/jpeg") return jpegSize(bytes);
  if (mimeType === "image/svg+xml") return svgSize(bytes);
  return null;
}

export function unsafeSvgReason(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes("<script")) return "script";
  if (/\son[a-z]+\s*=/.test(lower)) return "event handler";
  if (/(?:xlink:)?href\s*=\s*["']\s*(?:https?:|javascript:|\/\/)/.test(lower)) {
    return "external link";
  }
  if (lower.includes("<foreignobject")) return "foreignObject";
  return null;
}
