/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import { type Detection, findOutline } from './detect.ts';
import { gatherEvidence } from './evidence.ts';
import type { Corners, Point } from '@app/domain';
import type { Raster } from './geometry.ts';
import { slabWidth } from './measure.ts';
import { edgeOutside, meet, refineCorners, runsOn } from './refine.ts';
import { likelyShape, type Shape } from './shape.ts';

/** The outline is looked for in a copy of the photo with this many pixels on its long side. */
export const SMALL_SIDE = 800;
/** Pixels across the slab. Below this the plate would be enlarged more than 2.4 times. */
const smallest = 500;

export interface FoundSlab {
  corners: Corners;
  /** False: only a first guess for the person who drags the corners. */
  isSure: boolean;
  /** Why not sure, for the log and for tests. */
  doubts: readonly string[];
}

/**
 * Looks for a graded slab, standing upright or turned by up to 30 degrees. Undefined: nothing that has its shape.
 * small is the same photo with SMALL_SIDE: the server and the app make it each in their own way.
 */
export function findSlab(
  photo: Raster,
  small: Raster,
  shape: Shape = 'slab',
): FoundSlab | undefined {
  const pick = findOutline(small, shape);
  if (!pick) return undefined;
  return judge(photo, pick, photo.width / small.width, photo.height / small.height, shape);
}

/** How far a corner has come closer to the middle, or a whole side has moved inwards. */
function movedInside(before: Corners, after: Corners): number {
  const middle = [0, 1].map((axis) => before.reduce((sum, point) => sum + point[axis]! / 4, 0));
  const distance = ([x, y]: Point) => Math.hypot(x - middle[0]!, y - middle[1]!);
  const corners = before.map((point, index) => distance(point) - distance(after[index]!));
  const sides = before.map(([x, y], index) => {
    const next = (index + 1) % 4;
    const [dx, dy] = [before[next]![0] - x, before[next]![1] - y];
    const moved = (axis: 0 | 1) =>
      (after[index]![axis] + after[next]![axis] - before[index]![axis] - before[next]![axis]) / 2;
    // For corners in clockwise order (-dy, dx) points into the figure.
    return (moved(1) * dx - moved(0) * dy) / Math.hypot(dx, dy);
  });
  return Math.max(...corners, ...sides);
}

/** Open limits. Old and small cards, sleeves and toploaders are none of these, so somebody looks at them. */
const isUsual = (aspect: number, kind: Shape) =>
  kind === 'slab'
    ? aspect > 1.55 && aspect < 1.74
    : (aspect > 1.35 && aspect < 1.45) || (aspect > 1 / 1.45 && aspect < 1 / 1.35);

function judge(photo: Raster, pick: Detection, kx: number, ky: number, kind: Shape): FoundSlab {
  const guess = pick.corners.map(([x, y]) => [
    (x + 0.5) * kx,
    (y + 0.5) * ky,
  ]) as unknown as Corners;
  let { corners, sides } = refineCorners(photo, guess);
  const long = Math.max(photo.width, photo.height);
  // The see-through frame of a slab is at most 7 % of its width.
  const reach = Math.round(
    0.07 * Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]),
  );
  const lookOutside = () =>
    corners.map((p, i) => edgeOutside(photo, p, corners[(i + 1) % 4]!, reach));
  let outside = lookOutside();
  const moreThanOne = outside.some((o) => o.share > 0.8);
  if (moreThanOne) {
    // Mostly a ridge in the plastic was taken for the edge, so the line outside is the better first guess.
    // Now and then it is only a thing on the table, so this never counts as sure.
    const lines = outside.map((o, i) =>
      o.share > 0.8 ? o.line : ([corners[i]!, corners[(i + 1) % 4]!] as const),
    );
    const wider: Corners = [
      meet(lines[3]!, lines[0]!),
      meet(lines[0]!, lines[1]!),
      meet(lines[1]!, lines[2]!),
      meet(lines[2]!, lines[3]!),
    ];
    const shape = likelyShape(wider, photo, long);
    if (isUsual(shape.aspect, kind) && Math.abs(shape.skew) < 0.03) {
      ({ corners, sides } = refineCorners(photo, wider));
      outside = lookOutside();
    }
  }
  const rival = Math.max(...outside.map((o) => o.share));
  const seen = sides.map((s) => s?.seen ?? 0);
  const spread = sides.map((s) => s?.spread ?? 9);
  const moved = Math.max(
    ...corners.map((p, i) => Math.hypot(p[0] - guess[i]![0], p[1] - guess[i]![1])),
  );
  const beyond = corners.map((p, i) => runsOn(photo, p, corners[(i + 1) % 4]!));
  const shape = likelyShape(corners, photo, long);
  const doubts: string[] = [];
  if (moreThanOne) doubts.push('two lines could be the edge');
  const cut = corners.some(
    ([x, y]) =>
      x < 0.004 * long ||
      y < 0.004 * long ||
      x > photo.width - 0.004 * long ||
      y > photo.height - 0.004 * long,
  );
  if (cut) doubts.push('cut off by the edge of the photo');
  if (rival > 0.5) doubts.push('another line just outside');
  if (pick.score < 0.8) doubts.push('faint outline');
  if (Math.min(...seen) < 0.8) doubts.push('a side is not visible');
  if (Math.max(...spread) > 0.75) doubts.push('a side is not straight');
  if (Math.max(...beyond) > 0.7) doubts.push('a line runs on past the corner');
  if (!isUsual(shape.aspect, kind)) doubts.push(`not the shape of a ${kind}`);
  if (Math.abs(shape.skew) > 0.02) doubts.push('not a rectangle');
  if (moved > 0.03 * long) doubts.push('the two passes disagree');
  // The first pass sees colours. When the second one, which sees brightness only, ends up further inside,
  // the rim may be as bright as the table.
  if (movedInside(guess, corners) > 0.005 * long) doubts.push('the rim is as bright as the table');
  if (slabWidth(corners) < smallest) doubts.push('too small in the photo');
  if (doubts.length === 0 && kind === 'slab') {
    // Four good lines can still come from two slabs, a shadow, a sleeve, or a card and the end of its label.
    const { arcs, radius, offCentre } = gatherEvidence(photo, corners);
    if (Math.min(...arcs) < 0.55) doubts.push('a corner of the case is not visible');
    if (radius < 14) doubts.push('sharp corners, so a sleeve, a sheet or a box');
    if (offCentre > 5) doubts.push('the contents are not in the middle');
  }
  return { corners, isSure: doubts.length === 0, doubts };
}

/** Corners that came with an upload are in its pixels. We work, and keep the original, at 2400 pixels at most. */
export function scaleCorners(
  quad: Corners,
  from: { width: number; height: number },
  to: { width: number; height: number },
): Corners {
  const scale = ([x, y]: Point): Point => [
    (x * to.width) / from.width,
    (y * to.height) / from.height,
  ];
  const [a, b, c, d] = quad;
  return [scale(a), scale(b), scale(c), scale(d)];
}

/** Checks corners that come from outside: in order, inside the photo, and roughly the shape of a slab or a card. */
export function areUsable(
  quad: Corners,
  photo: { width: number; height: number },
  shape: Shape = 'slab',
): boolean {
  const slack = 2; // what lies outside the photo would have to be invented
  const inPhoto = quad.every(
    ([x, y]) => x >= -slack && y >= -slack && x <= photo.width + slack && y <= photo.height + slack,
  ); // false for NaN too
  // Clockwise and without a dent: every corner turns the same way.
  const turns = quad.every((p, i) => {
    const q = quad[(i + 1) % 4]!;
    const r = quad[(i + 2) % 4]!;
    return (
      (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]) >
      0.01 * photo.width * photo.height
    );
  });
  if (!inPhoto || !turns) return false;
  const side = (i: number, j: number) =>
    Math.hypot(quad[i]![0] - quad[j]![0], quad[i]![1] - quad[j]![1]);
  const ratio = (side(0, 3) + side(1, 2)) / (side(0, 1) + side(3, 2));
  // Seen at an angle, so wider than the range of real ones.
  return shape === 'slab' ? ratio > 1.3 && ratio < 2 : ratio > 0.45 && ratio < 2.3;
}
