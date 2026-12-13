import { describe, expect, it } from "vitest";
import { imageSize, sniffMime, unsafeSvgReason } from "./image-file";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("image file checks", () => {
  it("reads PNG dimensions and mime", () => {
    const bytes = png(1200, 1000);
    expect(sniffMime(bytes)).toBe("image/png");
    expect(imageSize(bytes, "image/png")).toEqual({ width: 1200, height: 1000 });
  });

  it("reads SVG dimensions from viewBox", () => {
    const bytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1000"></svg>'
    );
    expect(sniffMime(bytes)).toBe("image/svg+xml");
    expect(imageSize(bytes, "image/svg+xml")).toEqual({ width: 1200, height: 1000 });
  });

  it("detects PDF and PostScript vector uploads", () => {
    expect(sniffMime(new TextEncoder().encode("%PDF-1.7\n"))).toBe("application/pdf");
    expect(sniffMime(new TextEncoder().encode("%!PS-Adobe-3.0 EPSF-3.0\n"))).toBe(
      "application/postscript"
    );
    expect(imageSize(new TextEncoder().encode("%PDF-1.7\n"), "application/pdf")).toBeNull();
  });

  it("blocks scripts, event handlers and external links", () => {
    expect(unsafeSvgReason("<svg><script>alert(1)</script></svg>")).toBe("script");
    expect(unsafeSvgReason('<svg><rect onclick="x()"/></svg>')).toBe("event handler");
    expect(unsafeSvgReason('<svg><image href="https://evil"/></svg>')).toBe("external link");
    expect(unsafeSvgReason('<svg><rect width="10"/></svg>')).toBeNull();
  });
});
