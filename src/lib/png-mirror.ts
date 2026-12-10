// PNG для файлів друку (STUBS.md, PrintRenderer): горизонтальне дзеркало для
// термопереносу й плейсхолдер, коли в дизайну немає превʼю.
//
// Кодування й декодування робить fast-png (MIT, чиста JS, без WASM, тому
// працює у Cloudflare Workers). Власний код лише розвертає рядки пікселів і
// повертає метадані роздільності (pHYs), яких fast-png при кодуванні не пише.
import { decode, encode, type ImageData } from "fast-png";

/** Стеля пікселів: декодований RGBA 16 MP це ~64 MB, а Worker має 128 MB. */
export const MAX_MIRROR_PIXELS = 16_000_000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export class PngUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PngUnsupportedError";
  }
}

export function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Піксельна роздільність у PNG зберігається в пікселях на метр. */
export function dpiToPixelsPerMetre(dpi: number): number {
  return Math.round(dpi / 0.0254);
}

/** Вставляє чанк pHYs одразу після IHDR (перед ним, за специфікацією, мають бути лише IHDR/сигнатура). */
export function withResolution(png: Uint8Array, pixelsPerMetreX: number, pixelsPerMetreY = pixelsPerMetreX): Uint8Array {
  const ihdrEnd = 8 + 4 + 4 + 13 + 4; // сигнатура + довжина + тип + дані IHDR + CRC
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  view.setUint32(8, pixelsPerMetreX);
  view.setUint32(12, pixelsPerMetreY);
  chunk[16] = 1; // одиниця: метр
  view.setUint32(17, crc32(chunk.subarray(4, 17)));

  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, ihdrEnd), 0);
  out.set(chunk, ihdrEnd);
  out.set(png.subarray(ihdrEnd), ihdrEnd + chunk.length);
  return out;
}

export interface PngHeader {
  width: number;
  height: number;
}

export function pngHeader(bytes: Uint8Array): PngHeader | null {
  if (bytes.length < 24 || !isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Дзеркалить PNG по горизонталі. Піксельні дані не змінюються, лише порядок у рядках. */
export function mirrorPng(bytes: Uint8Array): Uint8Array {
  const header = pngHeader(bytes);
  if (!header) throw new PngUnsupportedError("Файл не є PNG");
  if (header.width * header.height > MAX_MIRROR_PIXELS) {
    throw new PngUnsupportedError(
      `Зображення завелике для автоматичного віддзеркалення (${header.width}×${header.height})`
    );
  }

  const image = decode(bytes);
  if (image.depth !== 8 && image.depth !== 16) {
    throw new PngUnsupportedError(`Глибина кольору ${image.depth} біт не підтримується`);
  }

  const { width, height, channels } = image;
  const flipped = image.data.slice();
  for (let y = 0; y < height; y += 1) {
    const row = y * width * channels;
    for (let x = 0; x < Math.floor(width / 2); x += 1) {
      const left = row + x * channels;
      const right = row + (width - 1 - x) * channels;
      for (let c = 0; c < channels; c += 1) {
        const tmp = flipped[left + c]!;
        flipped[left + c] = flipped[right + c]!;
        flipped[right + c] = tmp;
      }
    }
  }

  const data: ImageData = {
    width,
    height,
    data: flipped,
    depth: image.depth,
    channels,
    text: image.text,
    ...(image.palette ? { palette: image.palette } : {}),
    ...(image.transparency ? { transparency: image.transparency } : {})
  };

  const encoded = encode(data);
  return image.resolution && image.resolution.unit === 1
    ? withResolution(encoded, image.resolution.x, image.resolution.y)
    : encoded;
}

/**
 * Плейсхолдер файлу друку: діагональний градієнт зі стовпчиком біля лівого
 * краю, щоб дзеркальна версія помітно відрізнялася від прямої.
 */
export function placeholderPng(widthPx: number, heightPx: number, dpi = 300): Uint8Array {
  const width = Math.max(2, Math.min(4000, Math.round(widthPx)));
  const height = Math.max(2, Math.min(4000, Math.round(heightPx)));
  const data = new Uint8Array(width * height * 4);
  const stripe = Math.max(2, Math.round(width * 0.06));

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (x < stripe) {
        data[i] = 38;
        data[i + 1] = 38;
        data[i + 2] = 38;
      } else {
        data[i] = Math.round((x / width) * 232);
        data[i + 1] = Math.round((y / height) * 226);
        data[i + 2] = 208;
      }
      data[i + 3] = 255;
    }
  }

  return withResolution(encode({ width, height, data, depth: 8, channels: 4 }), dpiToPixelsPerMetre(dpi));
}
