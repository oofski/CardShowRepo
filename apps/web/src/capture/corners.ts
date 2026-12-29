import type { Corners, Point } from '@app/domain';
import { areUsable, rectangleToCorners, type Shape } from '@app/slab';

// The four corners of a slab in a photo, while a person sets them. Clockwise, the first one is the top left of the slab.

export interface Size {
  width: number;
  height: number;
}

/** So large is the straight slab that the person sees, 1 : 1.65 as the server makes it (.straight in capture.css). */
export const PREVIEW: Size = { width: 100, height: 165 };
/** The frame from which somebody begins when nothing was found. */
const SHAPES: Record<Shape, number> = { slab: 1.65, card: 1.4 };

/** Lays the photo over the preview so that the corners of the slab meet its corners. As CSS wants it. */
export function matrixFor(corners: Corners, { width, height }: Size): string {
  const [a, b, c, d, e, f, g, h] = rectangleToCorners(width, height, corners);
  // The way back from the photo to the rectangle: the adjugate of that matrix. Its last number has to be 1.
  const n = a * e - b * d;
  const rows = [
    [e - f * h, c * h - b, b * f - c * e],
    [f * g - d, a - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, n],
  ].map((row) => row.map((value) => value / n));
  const [[m0, m1, m2] = [], [m3, m4, m5] = [], [m6, m7] = []] = rows;
  return `matrix3d(${[m0, m3, 0, m6, m1, m4, 0, m7, 0, 0, 1, 0, m2, m5, 0, 1].join(',')})`;
}

const startAt = ([a, b, c, d]: Corners, first: 1 | 2): Corners =>
  first === 1 ? [b, c, d, a] : [c, d, a, b];

/** Upside down, or by a quarter when the slab lies on its side. */
export function turn(corners: Corners, photo: Size, shape: Shape = 'slab'): Corners {
  const turned = startAt(corners, 1);
  return areUsable(turned, photo, shape) ? turned : startAt(corners, 2);
}

/** Where a person begins: with what the phone has found, or with a frame of the same shape in the middle. */
export function startCorners(
  found: Corners | undefined,
  photo: Size,
  kind: Shape = 'slab',
): Corners {
  if (found === undefined) {
    const shape = SHAPES[kind];
    const width = 0.8 * Math.min(photo.width, photo.height / shape);
    const [left, top] = [(photo.width - width) / 2, (photo.height - width * shape) / 2];
    const [right, bottom] = [left + width, top + width * shape];
    return [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ];
  }
  // A slab that is cut off has corners outside the photo, where nobody can take hold of them.
  const [a, b, c, d] = found;
  const inside: Corners = [within(a, photo), within(b, photo), within(c, photo), within(d, photo)];
  const turned = startAt(inside, 1);
  const isRight = areUsable(inside, photo, kind);
  return !isRight && areUsable(turned, photo, kind) ? turned : inside;
}

const within = ([x, y]: Point, { width, height }: Size): Point => [
  Math.min(width, Math.max(0, x)),
  Math.min(height, Math.max(0, y)),
];

/** One corner somewhere else, and never outside of the photo. */
export function moveCorner(corners: Corners, index: number, to: Point, photo: Size): Corners {
  const moved = within(to, photo);
  const [a, b, c, d] = corners;
  return [
    index === 0 ? moved : a,
    index === 1 ? moved : b,
    index === 2 ? moved : c,
    index === 3 ? moved : d,
  ];
}

type Pair = [number, number];
/** As the API takes them. */
export const toSend = ([a, b, c, d]: Corners): [Pair, Pair, Pair, Pair] => [
  [...a],
  [...b],
  [...c],
  [...d],
];
