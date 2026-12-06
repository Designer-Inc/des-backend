import { decode, encode } from "fast-png";
import { describe, expect, it } from "vitest";
import {
  PngUnsupportedError,
  dpiToPixelsPerMetre,
  isPng,
  mirrorPng,
  placeholderPng,
  pngHeader,
  withResolution
} from "./png-mirror";

function rgba(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 1) data[i] = (i * 7 + 3) % 256;
  return data;
}

describe("mirrorPng", () => {
  it("reverses pixels in every row and keeps the rows in place", () => {
    const width = 5;
    const height = 3;
    const data = rgba(width, height);
    const mirrored = decode(mirrorPng(encode({ width, height, data, depth: 8, channels: 4 })));

    expect(mirrored.width).toBe(width);
    expect(mirrored.height).toBe(height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const from = (y * width + x) * 4;
        const to = (y * width + (width - 1 - x)) * 4;
        expect(Array.from(mirrored.data.slice(to, to + 4))).toEqual(Array.from(data.slice(from, from + 4)));
      }
    }
  });

  it("is its own inverse", () => {
    const original = rgba(7, 4);
    const png = encode({ width: 7, height: 4, data: original, depth: 8, channels: 4 });
    const twice = decode(mirrorPng(mirrorPng(png)));
    expect(Array.from(twice.data)).toEqual(Array.from(original));
  });

  it("handles grayscale, RGB, 16-bit and indexed images", () => {
    const gray = encode({ width: 3, height: 1, data: new Uint8Array([1, 2, 3]), depth: 8, channels: 1 });
    expect(Array.from(decode(mirrorPng(gray)).data)).toEqual([3, 2, 1]);

    const rgb = encode({ width: 2, height: 1, data: new Uint8Array([1, 2, 3, 4, 5, 6]), depth: 8, channels: 3 });
    expect(Array.from(decode(mirrorPng(rgb)).data)).toEqual([4, 5, 6, 1, 2, 3]);

    const deep = encode({ width: 2, height: 1, data: new Uint16Array([1000, 2000]), depth: 16, channels: 1 });
    expect(Array.from(decode(mirrorPng(deep)).data)).toEqual([2000, 1000]);

    const indexed = encode({
      width: 3,
      height: 1,
      data: new Uint8Array([0, 1, 2]),
      depth: 8,
      channels: 1,
      palette: [
        [0, 0, 0],
        [255, 0, 0],
        [0, 255, 0]
      ]
    });
    const mirroredIndexed = decode(mirrorPng(indexed));
    expect(Array.from(mirroredIndexed.data)).toEqual([2, 1, 0]);
    expect(mirroredIndexed.palette).toHaveLength(3);
  });

  it("leaves the middle column of an odd-width image alone", () => {
    const png = encode({ width: 3, height: 1, data: new Uint8Array([10, 20, 30]), depth: 8, channels: 1 });
    expect(Array.from(decode(mirrorPng(png)).data)).toEqual([30, 20, 10]);
  });

  it("keeps the print resolution in the pHYs chunk", () => {
    const png = withResolution(
      encode({ width: 4, height: 2, data: rgba(4, 2), depth: 8, channels: 4 }),
      dpiToPixelsPerMetre(300)
    );
    const mirrored = decode(mirrorPng(png));
    expect(mirrored.resolution).toEqual({ x: 11811, y: 11811, unit: 1 });
  });

  it("rejects non-PNG bytes, low bit depth and oversized images", () => {
    expect(() => mirrorPng(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toThrow(PngUnsupportedError);
    expect(() => mirrorPng(new Uint8Array(30))).toThrow(PngUnsupportedError);

    const packed = encode({
      width: 4,
      height: 1,
      data: new Uint8Array([0b00011011]),
      depth: 2,
      channels: 1
    });
    expect(() => mirrorPng(packed)).toThrow(/2 біт/);

    // Підміняємо розміри в IHDR: байти не змінюємо, лише заявлені 5000×5000.
    const big = encode({ width: 2, height: 2, data: rgba(2, 2), depth: 8, channels: 4 });
    const view = new DataView(big.buffer, big.byteOffset, big.byteLength);
    view.setUint32(16, 5000);
    view.setUint32(20, 5000);
    expect(() => mirrorPng(big)).toThrow(/завелике/);
  });
});

describe("placeholderPng", () => {
  it("is a valid PNG of the requested size with 300 DPI", () => {
    const png = placeholderPng(120, 140);
    expect(isPng(png)).toBe(true);
    expect(pngHeader(png)).toEqual({ width: 120, height: 140 });
    const decoded = decode(png);
    expect(decoded.resolution).toEqual({ x: 11811, y: 11811, unit: 1 });
    expect(decoded.channels).toBe(4);
  });

  it("clamps absurd sizes", () => {
    expect(pngHeader(placeholderPng(100000, 1))).toEqual({ width: 4000, height: 2 });
  });

  it("differs from its mirror, so the pair is distinguishable", () => {
    const png = placeholderPng(60, 40);
    expect(Array.from(decode(mirrorPng(png)).data)).not.toEqual(Array.from(decode(png).data));
  });
});

describe("withResolution", () => {
  it("keeps the image decodable and the pixels intact", () => {
    const data = rgba(3, 3);
    const png = encode({ width: 3, height: 3, data, depth: 8, channels: 4 });
    const tagged = decode(withResolution(png, 5000, 6000));
    expect(tagged.resolution).toEqual({ x: 5000, y: 6000, unit: 1 });
    expect(Array.from(tagged.data)).toEqual(Array.from(data));
  });
});
