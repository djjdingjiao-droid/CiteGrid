import { rectangle, rotatePoint } from "./selection.ts";
import type { BBox } from "./types";

export function screenBox(b: BBox, angle: number) {
  return rectangle(rotatePoint([b[0], b[1]], angle), rotatePoint([b[2], b[3]], angle));
}

export function boxStyle(b: BBox) {
  return {
    left: b[0] * 100 + "%",
    top: b[1] * 100 + "%",
    width: (b[2] - b[0]) * 100 + "%",
    height: (b[3] - b[1]) * 100 + "%",
  };
}

/** Scale to the actual integer backing dimensions. The page and its overlays
 * share fractional CSS dimensions even when a large canvas is downsampled. */
export function pdfPixels(viewWidth: number, viewHeight: number, dpr: number) {
  if (!(viewWidth > 0 && viewHeight > 0)) throw new Error("INVALID_SIZE");
  const scale = Math.min(
    dpr || 1,
    3,
    Math.sqrt(12_000_000 / (viewWidth * viewHeight)),
    16_380 / Math.max(viewWidth, viewHeight),
  );
  const width = Math.max(1, Math.floor(viewWidth * scale));
  const height = Math.max(1, Math.floor(viewHeight * scale));
  return { width, height, transform: [width / viewWidth, 0, 0, height / viewHeight, 0, 0] };
}
