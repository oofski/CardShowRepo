import type { Corners, Point } from '@app/domain';

/** 3 x 3, row by row. */
export type Matrix = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
/** Rows of bytes, three for each pixel. */
export interface Raster {
  data: Uint8Array;
  width: number;
  height: number;
  channels: 3;
}

/** What the photo shows of a card and next to it: small, straight and in linear light. */
export interface Around {
  /** Red, green and blue of each cell, 0 to 1. Below 0: not on the photo. */
  cells: Float32Array;
  /** So many cells the card has, and so many lie next to it on each side. */
  across: number;
  down: number;
  margin: number;
}
/** A straight picture of a slab or a card, and what the photo shows next to it. */
export interface Plate extends Raster {
  around?: Around;
}

/** The map from a rectangle of this size, whose corner is at 0,0, onto the four corners. */
export function rectangleToCorners(width: number, height: number, [p, q, r, s]: Corners): Matrix {
  // The closed form for the unit square (Heckbert 1989), then a change of scale.
  const dx1 = q[0] - r[0];
  const dy1 = q[1] - r[1];
  const dx2 = s[0] - r[0];
  const dy2 = s[1] - r[1];
  const sx = p[0] - q[0] + r[0] - s[0];
  const sy = p[1] - q[1] + r[1] - s[1];
  const d = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / d;
  const h = (dx1 * sy - sx * dy1) / d;
  return [
    (q[0] - p[0] + g * q[0]) / width,
    (s[0] - p[0] + h * s[0]) / height,
    p[0],
    (q[1] - p[1] + g * q[1]) / width,
    (s[1] - p[1] + h * s[1]) / height,
    p[1],
    g / width,
    h / height,
    1,
  ];
}

export function project(m: Matrix, x: number, y: number): Point {
  const d = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / d, (m[3] * x + m[4] * y + m[5]) / d];
}

/** Height divided by width of the real rectangle, and how far its sides are from a right angle (as a cosine). */
export function trueShape(
  quad: Corners,
  photo: { width: number; height: number },
  focal: number,
): { aspect: number; skew: number } {
  const m = rectangleToCorners(1, 1, quad);
  const cx = photo.width / 2;
  const cy = photo.height / 2;
  const u = [(m[0] - cx * m[6]) / focal, (m[3] - cy * m[6]) / focal, m[6]] as const;
  const v = [(m[1] - cx * m[7]) / focal, (m[4] - cy * m[7]) / focal, m[7]] as const;
  const lu = Math.hypot(...u);
  const lv = Math.hypot(...v);
  return { aspect: lv / lu, skew: (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv) };
}
