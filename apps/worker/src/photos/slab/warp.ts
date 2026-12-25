/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners, Point } from '@app/domain';
import { type Raster, rectangleToCorners } from './geometry.ts';

const steps = 256; // positions between two pixels in the filter table
/** Lanczos with 4 lobes, the filter of the specification. Each row holds 8 weights that add up to 1. */
const lanczos = new Float32Array((steps + 1) * 8);
for (let s = 0; s <= steps; s++) {
  const weights = Array.from({ length: 8 }, (_, i) => {
    const x = (i - 3 - s / steps) * Math.PI;
    return Math.abs(x) < 1e-9
      ? 1
      : Math.abs(x) >= 4 * Math.PI
        ? 0
        : (4 * Math.sin(x) * Math.sin(x / 4)) / (x * x);
  });
  const sum = weights.reduce((a, b) => a + b);
  lanczos.set(
    weights.map((w) => w / sum),
    s * 8,
  );
}

/**
 * Cuts the figure between the four corners out of the photo and makes it a straight rectangle of 3 channels.
 * First along the rows, then along the columns (Catmull and Smith 1980): 16 pixels per result instead of 64.
 */
export function warp(photo: Raster, corners: Corners, width: number, height: number): Raster {
  // The two passes only work for a slab that stands. One that lies is read with x and y exchanged.
  const [topLeft, , , bottomLeft] = corners;
  const [across, down] = [bottomLeft[0] - topLeft[0], bottomLeft[1] - topLeft[1]];
  if (Math.abs(across) <= Math.abs(down)) return warpStanding(photo, corners, width, height);
  const [a, b, c, d] = corners;
  const turn = ([x, y]: Point): Point => [y, x];
  return warpStanding(exchange(photo), [turn(a), turn(b), turn(c), turn(d)], width, height);
}

function exchange({ data, width, height, channels }: Raster): Raster {
  const result = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * channels;
      const to = (x * height + y) * channels;
      result[to] = data[from]!;
      result[to + 1] = data[from + 1]!;
      result[to + 2] = data[from + 2]!;
    }
  }
  return { data: result, width: height, height: width, channels };
}

function warpStanding(photo: Raster, corners: Corners, width: number, height: number): Raster {
  const [a, b, c, d, e, f, g, h, i] = rectangleToCorners(width, height, corners);
  const { data, width: w, channels: n } = photo;
  // Only the rows of the photo that are needed.
  const ys = [0, width].flatMap((u) =>
    [0, height].map((v) => (d * u + e * v + f) / (g * u + h * v + i)),
  );
  const firstRow = Math.max(0, Math.floor(Math.min(...ys)) - 5);
  const lastRow = Math.min(photo.height - 1, Math.ceil(Math.max(...ys)) + 5);
  const rows = lastRow - firstRow + 1;
  const half = new Float32Array(width * rows * 3);
  const rowLength = width * 3;
  for (let y = firstRow; y <= lastRow; y++) {
    let out = (y - firstRow) * rowLength;
    const line = y * w * n;
    for (let o = 0; o < width; o++) {
      const u = o + 0.5;
      // Which height on the plate has this column at this row of the photo?
      const py = y + 0.5;
      const v = ((g * u + i) * py - d * u - f) / (e - h * py);
      const x = (a * u + b * v + c) / (g * u + h * v + i) - 0.5;
      const left = Math.floor(x);
      const k = Math.round((x - left) * steps) * 8;
      let r0 = 0;
      let r1 = 0;
      let r2 = 0;
      if (left >= 3 && left < w - 4) {
        let p = line + (left - 3) * n;
        for (let t = k; t < k + 8; t++, p += n) {
          const m = lanczos[t]!;
          r0 += data[p]! * m;
          r1 += data[p + 1]! * m;
          r2 += data[p + 2]! * m;
        }
      } else {
        for (let t = 0; t < 8; t++) {
          const p = line + Math.max(0, Math.min(w - 1, left - 3 + t)) * n;
          const m = lanczos[k + t]!;
          r0 += data[p]! * m;
          r1 += data[p + 1]! * m;
          r2 += data[p + 2]! * m;
        }
      }
      half[out++] = r0;
      half[out++] = r1;
      half[out++] = r2;
    }
  }
  const result = new Uint8ClampedArray(width * height * 3);
  let out = 0;
  for (let q = 0; q < height; q++) {
    const v = q + 0.5;
    for (let o = 0; o < width; o++) {
      const u = o + 0.5;
      const y = (d * u + e * v + f) / (g * u + h * v + i) - 0.5 - firstRow;
      const above = Math.floor(y);
      const k = Math.round((y - above) * steps) * 8;
      let r0 = 0;
      let r1 = 0;
      let r2 = 0;
      for (let t = 0; t < 8; t++) {
        const p = Math.max(0, Math.min(rows - 1, above - 3 + t)) * rowLength + o * 3;
        const m = lanczos[k + t]!;
        r0 += half[p]! * m;
        r1 += half[p + 1]! * m;
        r2 += half[p + 2]! * m;
      }
      result[out++] = r0;
      result[out++] = r1;
      result[out++] = r2;
    }
  }
  return { data: new Uint8Array(result.buffer), width: width, height: height, channels: 3 };
}
