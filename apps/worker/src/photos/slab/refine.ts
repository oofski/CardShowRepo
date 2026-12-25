/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners, Point } from '@app/domain';
import type { Raster } from './geometry.ts';

const stations = 64;
/** Pixels along the side that are averaged at each station. It calms noise and wood grain. */
const along = 9;

export interface RefinedSide {
  /** Two points on the line, outside the rounded corners. */
  line: readonly [Point, Point];
  /** Share of the stations where the photo really has an edge on this line. */
  seen: number;
  /** Typical distance between these edges and the line, in pixels. */
  spread: number;
}

/** The edges in a strip along a side: one row per station, one column per pixel across, from `inner` inside to `outer` outside. */
interface Strip {
  span: number;
  /** For each cell the exact column of the edge within 1.5 pixels, or 0 when there is none. */
  ridge: Float32Array;
  /** The place on the photo. */
  at: (station: number, column: number) => Point;
}

function readStrip(
  photo: Raster,
  from: Point,
  to: Point,
  inner: number,
  outer: number,
  begin: number,
  end: number,
): Strip {
  const { data, width, height, channels } = photo;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const ux = (to[0] - from[0]) / length;
  const uy = (to[1] - from[1]) / length;
  const at = (station: number, column: number): Point => {
    const t = (begin + ((end - begin) * station) / (stations - 1)) * length;
    // For corners in clockwise order (uy, -ux) points out of the figure.
    return [from[0] + ux * t + uy * (column - inner), from[1] + uy * t - ux * (column - inner)];
  };
  const span = inner + outer + 1;
  const strength = new Float32Array(stations * span);
  // Brightness, and not the colours: JPEG stores those in blocks of 16 pixels, and the border of a block
  // next to the slab looks like its edge.
  const profile = new Float32Array(span);
  for (let s = 0; s < stations; s++) {
    profile.fill(0);
    for (let o = 0; o < span; o++) {
      const [px, py] = at(s, o);
      for (let a = -(along >> 1); a <= along >> 1; a++) {
        const x = Math.max(0, Math.min(width - 1.001, px + ux * a - 0.5));
        const y = Math.max(0, Math.min(height - 1.001, py + uy * a - 0.5));
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        const fx = x - ix;
        const fy = y - iy;
        const i = (iy * width + ix) * channels;
        const j = i + width * channels;
        const light = (p: number) => 0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!;
        profile[o]! +=
          ((light(i) * (1 - fx) + light(i + channels) * fx) * (1 - fy) +
            (light(j) * (1 - fx) + light(j + channels) * fx) * fy) /
          along;
      }
    }
    for (let o = 2; o < span - 2; o++) {
      const slope = 2 * profile[o + 2]! + profile[o + 1]! - profile[o - 1]! - 2 * profile[o - 2]!;
      strength[s * span + o] = Math.abs(slope) / 5;
    }
  }
  // An edge must stand out from the table, which is the outer end of the strip.
  const table = new Float32Array(stations * 10);
  for (let s = 0; s < stations; s++)
    table.set(strength.subarray(s * span + span - 12, s * span + span - 2), s * 10);
  const least = Math.max(1.2, 2.5 * table.sort()[table.length >> 1]!);
  const ridge = new Float32Array(stations * span);
  const peak = new Float32Array(stations * span); // strength of the ridge that a cell points to
  for (let s = 0; s < stations; s++)
    for (let o = 3; o < span - 3; o++) {
      const p = s * span + o;
      const [left, here, right] = [strength[p - 1]!, strength[p]!, strength[p + 1]!];
      if (here < least || here < left || here <= right) continue;
      const exact = o + (left - right) / (2 * (left - 2 * here + right));
      for (let q = p - 1; q <= p + 1; q++)
        if (here > peak[q]!) {
          peak[q] = here;
          ridge[q] = exact;
        }
    }
  return { span, at, ridge };
}

/**
 * Finds the outermost edge near one side, in the full photo. A clear rim shows several lines close together
 * (the edge itself, its bevel, a ridge), so the strongest one is often not the outer one.
 */
function refineSide(photo: Raster, from: Point, to: Point): RefinedSide | undefined {
  const reach = 26;
  const strip = readStrip(photo, from, to, reach, reach, 0.05, 0.95);
  const grid: { offset: number; lean: number; seen: number }[] = [];
  for (let offset = 4; offset <= strip.span - 5; offset++)
    for (let lean = -14; lean <= 14; lean++) {
      if (offset - Math.abs(lean) / 2 < 3 || offset + Math.abs(lean) / 2 > strip.span - 4) continue;
      let hits = 0;
      for (let s = 0; s < stations; s++)
        if (
          strip.ridge[s * strip.span + Math.round(offset + lean * (s / (stations - 1) - 0.5))]! > 0
        )
          hits++;
      grid.push({ offset, lean, seen: hits / stations });
    }
  const most = Math.max(...grid.map((g) => g.seen));
  if (most < 0.35) return undefined;
  const good = grid.filter((g) => g.seen >= Math.max(0.35, 0.75 * most));
  const outer = Math.max(...good.map((g) => g.offset));
  let line = good.filter((g) => g.offset >= outer - 2).reduce((a, b) => (b.seen > a.seen ? b : a));
  let spread = 0;
  for (let round = 0; round < 3; round++) {
    // A straight line through the ridges by least squares.
    let [n, sx, sy, sxx, sxy, gap] = [0, 0, 0, 0, 0, 0];
    for (let s = 0; s < stations; s++) {
      const x = s / (stations - 1) - 0.5;
      const expected = line.offset + line.lean * x;
      const y = strip.ridge[s * strip.span + Math.round(expected)]!;
      if (y === 0) continue;
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      gap += Math.abs(y - expected);
    }
    if (n < 8) return undefined;
    const lean = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    line = { lean, offset: (sy - lean * sx) / n, seen: n / stations };
    spread = gap / n;
  }
  return {
    line: [
      strip.at(0, line.offset - line.lean / 2),
      strip.at(stations - 1, line.offset + line.lean / 2),
    ],
    seen: line.seen,
    spread,
  };
}

/**
 * Is there a second line further out that could be the true edge? The answer is the longest unbroken piece of
 * such a line as a share of the side. Lines that go on past both corners belong to the table and do not count.
 */
export function edgeOutside(
  photo: Raster,
  from: Point,
  to: Point,
  reach: number,
): { share: number; line: readonly [Point, Point] } {
  const strip = readStrip(photo, from, to, 0, reach + 14, -0.12, 1.12);
  const first = Math.round((0.12 / 1.24) * (stations - 1));
  let longest = 0;
  let place = [0, 0];
  for (let offset = 10; offset <= reach; offset++)
    for (let lean = -10; lean <= 10; lean += 2) {
      const hit = (s: number) =>
        strip.ridge[s * strip.span + Math.round(offset + lean * (s / (stations - 1) - 0.5))]! > 0;
      let before = 0;
      let after = 0;
      for (let s = 0; s < first - 1; s++) {
        if (hit(s)) before++;
        if (hit(stations - 1 - s)) after++;
      }
      if (before + after > first - 1) continue;
      let run = 0;
      let gaps = 0;
      for (let s = first; s < stations - first; s++) {
        if (hit(s)) run++;
        else if (++gaps > 1) run = gaps = 0;
        if (run > longest) [longest, place] = [run, [offset - lean / 2, offset + lean / 2]];
      }
    }
  return {
    share: longest / (stations - 2 * first),
    line: [strip.at(0, place[0]!), strip.at(stations - 1, place[1]!)],
  };
}

/** How much of the line is still an edge just past one of its corners. The side of a slab ends there. */
export function runsOn(photo: Raster, from: Point, to: Point): number {
  const middle = 14;
  const share = (begin: number, end: number) => {
    const strip = readStrip(photo, from, to, middle, middle, begin, end);
    let hits = 0;
    for (let s = 0; s < stations; s++)
      if (Math.abs(strip.ridge[s * strip.span + middle]! - middle) < 1.5) hits++;
    return hits / stations;
  };
  return Math.max(share(-0.09, -0.015), share(1.015, 1.09));
}

export function meet([a, b]: readonly [Point, Point], [c, d]: readonly [Point, Point]): Point {
  const p = a[0] * b[1] - a[1] * b[0];
  const q = c[0] * d[1] - c[1] * d[0];
  const den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
  return [
    (p * (c[0] - d[0]) - (a[0] - b[0]) * q) / den,
    (p * (c[1] - d[1]) - (a[1] - b[1]) * q) / den,
  ];
}

export function refineCorners(
  photo: Raster,
  quad: Corners,
): { corners: Corners; sides: readonly (RefinedSide | undefined)[] } {
  const sides = quad.map((p, i) => refineSide(photo, p, quad[(i + 1) % 4]!));
  const line = (i: number): readonly [Point, Point] =>
    sides[i]?.line ?? [quad[i]!, quad[(i + 1) % 4]!];
  return {
    corners: [
      meet(line(3), line(0)),
      meet(line(0), line(1)),
      meet(line(1), line(2)),
      meet(line(2), line(3)),
    ],
    sides,
  };
}
