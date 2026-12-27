/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners, Point } from '@app/domain';
import { type Raster, trueShape } from './geometry.ts';

/** Height divided by width. Cards in a sleeve, a toploader or a magnetic case are 1.33 to 1.42. */
const aspects = { lowest: 1.52, highest: 1.76 };
const linesPerDirection = 45;
const leastSupport = 0.6;

export interface Detection {
  corners: Corners;
  score: number;
  support: readonly number[];
  beyond: readonly number[];
  aspect: number;
  skew: number;
}

/** An edge map of one direction: "upright" lines, x = at + slope * (y - middle). The other direction is transposed. */
interface EdgeMap {
  width: number;
  height: number;
  /** For each pixel 0, or 1 to 255: how sure it is an edge. */
  weight: Uint8Array;
  /** Slope of the edge through the pixel. */
  slope: Float32Array;
}
interface Line {
  at: number;
  slope: number;
  /** sum[y] is the number of rows above y in which the line lies on an edge. */
  sum: Uint16Array;
}

export function findEdges(proxy: Raster): [EdgeMap, EdgeMap] {
  const { width: w, height: h, data, channels } = proxy;
  const size = w * h;
  const gx = new Float32Array(size);
  const gy = new Float32Array(size);
  const strength = new Float32Array(size);
  const row = w * channels;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      for (let c = 0; c < 3; c++) {
        // Sobel on each colour. The colour with the strongest edge counts: a clear rim on a green mat hardly changes the brightness.
        const i = p * channels + c;
        const a = data[i - row - channels]!;
        const b = data[i - row]!;
        const d = data[i - row + channels]!;
        const e = data[i - channels]!;
        const f = data[i + channels]!;
        const g = data[i + row - channels]!;
        const j = data[i + row]!;
        const k = data[i + row + channels]!;
        const dx = d + 2 * f + k - a - 2 * e - g;
        const dy = g + 2 * j + k - a - 2 * b - d;
        const s = dx * dx + dy * dy;
        if (s > strength[p]!) {
          strength[p] = s;
          gx[p] = dx;
          gy[p] = dy;
        }
      }
    }
  for (let p = 0; p < size; p++) strength[p] = Math.sqrt(strength[p]!);
  const usual = localMedian(strength, w, h, 40);

  const upright: EdgeMap = {
    width: w,
    height: h,
    weight: new Uint8Array(size),
    slope: new Float32Array(size),
  };
  const level: EdgeMap = {
    width: h,
    height: w,
    weight: new Uint8Array(size),
    slope: new Float32Array(size),
  };
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const s = strength[p]!;
      const least = Math.max(14, 1.8 * usual[p]!);
      if (s < least) continue;
      const weight = Math.min(255, 60 + (60 * (s - least)) / least);
      const flat = Math.abs(gx[p]!) > Math.abs(gy[p]!);
      // Keep only the ridge of the edge.
      if (flat) {
        if (s < strength[p - 1]! || s <= strength[p + 1]!) continue;
        upright.weight[p] = weight;
        upright.slope[p] = -gy[p]! / gx[p]!;
      } else {
        if (s < strength[p - w]! || s <= strength[p + w]!) continue;
        const q = x * h + y;
        level.weight[q] = weight;
        level.slope[q] = -gx[p]! / gy[p]!;
      }
    }
  return [upright, level];
}

/** The usual edge strength around each pixel, from tiles: high on wood, low on cloth. */
function localMedian(values: Float32Array, w: number, h: number, tile: number): Float32Array {
  const cols = Math.ceil(w / tile);
  const rows = Math.ceil(h / tile);
  const medians = new Float32Array(cols * rows);
  const bucket = new Float32Array((tile / 2 + 1) ** 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let n = 0;
      for (let y = r * tile; y < Math.min(h, (r + 1) * tile); y += 2)
        for (let x = c * tile; x < Math.min(w, (c + 1) * tile); x += 2)
          bucket[n++] = values[y * w + x]!;
      medians[r * cols + c] = bucket.subarray(0, n).sort()[n >> 1]!;
    }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      out[y * w + x] = medians[Math.floor(y / tile) * cols + Math.floor(x / tile)]!;
  return out;
}

const steepest = 0.6; // 31 degrees
function findLines(map: EdgeMap): Line[] {
  const { width: w, height: h, weight, slope } = map;
  const step = 2 / h;
  const slopes = Math.round((2 * steepest) / step) + 1;
  const votes = new Float32Array(slopes * w);
  const spread = Math.round(0.07 / step);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const v = weight[p]!;
      if (v === 0) continue;
      const middle = Math.round((slope[p]! + steepest) / step);
      for (let k = Math.max(0, middle - spread); k <= Math.min(slopes - 1, middle + spread); k++) {
        const at = Math.round(x - (k * step - steepest) * (y - h / 2));
        if (at >= 0 && at < w) votes[k * w + at]! += v;
      }
    }
  const found: { at: number; k: number; votes: number }[] = [];
  for (let k = 1; k < slopes - 1; k++)
    for (let at = 1; at < w - 1; at++) {
      const i = k * w + at;
      const v = votes[i]!;
      if (v < 60 * 0.12 * h) continue;
      if (
        v < votes[i - 1]! ||
        v <= votes[i + 1]! ||
        v < votes[i - w]! ||
        v <= votes[i + w]! ||
        v < votes[i - w - 1]! ||
        v < votes[i - w + 1]! ||
        v <= votes[i + w - 1]! ||
        v <= votes[i + w + 1]!
      )
        continue;
      found.push({ at, k, votes: v });
    }
  found.sort((a, b) => b.votes - a.votes);
  const lines: Line[] = [];
  for (const { at, k } of found) {
    if (lines.length === linesPerDirection) break;
    const s = k * step - steepest;
    // The same edge again, a hair apart.
    if (lines.some((l) => Math.abs(l.at - at) < 2.5 && Math.abs(l.slope - s) * h < 8)) continue;
    lines.push({ at, slope: s, sum: walk(map, at, s) });
  }
  return lines;
}

/** Counts the rows in which the line meets an edge that runs the same way. */
function walk({ width: w, height: h, weight, slope }: EdgeMap, at: number, s: number): Uint16Array {
  const sum = new Uint16Array(h + 1);
  for (let y = 0; y < h; y++) {
    const x = Math.round(at + s * (y - h / 2));
    let hit = 0;
    for (let d = -1; d <= 1 && hit === 0; d++) {
      const p = y * w + x + d;
      if (x + d >= 0 && x + d < w && weight[p]! > 0 && Math.abs(slope[p]! - s) < 0.3) hit = 1;
    }
    sum[y + 1] = sum[y]! + hit;
  }
  return sum;
}

/** The share of rows with an edge between the two ends, 0 when outside the picture. */
function share(line: Line, from: number, to: number): number {
  const last = line.sum.length - 1;
  const a = Math.max(0, Math.min(last, Math.round(from)));
  const b = Math.max(0, Math.min(last, Math.round(to)));
  return b - a < 3 ? 0 : (line.sum[b]! - line.sum[a]!) / (b - a);
}

/** Where an upright and a level line cross. */
function cross(v: Line, l: Line, w: number, h: number): Point {
  // x = v.at + v.slope (y - h/2) and y = l.at + l.slope (x - w/2)
  const x = (v.at + v.slope * (l.at - (l.slope * w) / 2 - h / 2)) / (1 - v.slope * l.slope);
  return [x, l.at + l.slope * (x - w / 2)];
}

/** How well a side is seen between its two rounded corners. */
const middle = (line: Line, from: number, to: number) =>
  share(line, from + 0.04 * (to - from), to - 0.04 * (to - from));
/** How much of it goes on past the corners, as the lines of a table do. */
const past = (line: Line, from: number, to: number) =>
  Math.max(
    share(line, from - 0.14 * (to - from), from - 0.02 * (to - from)),
    share(line, to + 0.02 * (to - from), to + 0.14 * (to - from)),
  );

/** How much worse than the best figure one may score and still be compared by its size. */
const slack = 0.12;

/** All figures of four lines that could be a slab and score nearly as well as the best one. */
function findFigures(proxy: Raster): Detection[] {
  const { width: w, height: h } = proxy;
  const [upright, level] = findEdges(proxy);
  const vs = findLines(upright).sort((a, b) => a.at - b.at);
  const ls = findLines(level).sort((a, b) => a.at - b.at);
  const long = Math.max(w, h);
  const all: Detection[] = [];
  let best = 0;
  // Every upright line with every level line, once. A corner may lie a little outside, so that a slab that is cut off is known as such.
  const crossings = vs.map((v) => ls.map((l) => cross(v, l, w, h)));
  const isInside = crossings.map((row) =>
    row.map(([x, y]) => x > -0.05 * w && y > -0.05 * h && x < 1.05 * w && y < 1.05 * h),
  );
  for (let i = 0; i < vs.length; i++)
    for (let k = i + 1; k < vs.length; k++) {
      const left = vs[i]!;
      const right = vs[k]!;
      const across = right.at - left.at;
      if (across < 0.25 * w || Math.abs(left.slope - right.slope) > 0.4) continue;
      for (let j = 0; j < ls.length; j++) {
        if (!isInside[i]![j] || !isInside[k]![j]) continue;
        const top = ls[j]!;
        const a = crossings[i]![j]!;
        const b = crossings[k]![j]!;
        const seenTop = middle(top, a[0], b[0]);
        if (seenTop < leastSupport) continue;
        for (let m = j + 1; m < ls.length; m++) {
          const bottom = ls[m]!;
          const down = bottom.at - top.at;
          if (down > 1.95 * across) break;
          if (
            down < 1.35 * across ||
            !isInside[i]![m] ||
            !isInside[k]![m] ||
            Math.abs(top.slope - bottom.slope) > 0.4
          )
            continue;
          const c = crossings[k]![m]!;
          const d = crossings[i]![m]!;
          const seenLeft = middle(left, a[1], d[1]);
          const seenRight = middle(right, b[1], c[1]);
          const seenBottom = middle(bottom, d[0], c[0]);
          const least = Math.min(seenTop, seenLeft, seenRight, seenBottom);
          const most = 0.5 * least + (seenTop + seenLeft + seenRight + seenBottom) / 8;
          if (least < leastSupport || most < best - slack) continue;
          const beyond = [
            past(top, a[0], b[0]),
            past(right, b[1], c[1]),
            past(bottom, d[0], c[0]),
            past(left, a[1], d[1]),
          ];
          const score = most - beyond.reduce((x, y) => x + Math.max(0, y - 0.15), 0) / 4;
          if (score < best - slack) continue;
          const corners: Corners = [a, b, c, d];
          const shape = likelyShape(corners, proxy, long);
          if (
            shape.aspect < aspects.lowest ||
            shape.aspect > aspects.highest ||
            Math.abs(shape.skew) > 0.05
          )
            continue;
          best = Math.max(best, score);
          all.push({
            corners,
            support: [seenTop, seenRight, seenBottom, seenLeft],
            beyond,
            ...shape,
            score,
          });
        }
      }
    }
  return all.filter((q) => q.score >= best - slack);
}

/** The focal length is not known: a phone's main camera is about 0.75 x the long side, twice zoomed 1.5 x. The best right angles win. */
export function likelyShape(
  corners: Corners,
  photo: { width: number; height: number },
  long: number,
): { aspect: number; skew: number } {
  return [0.75, 1.05, 1.5]
    .map((f) => trueShape(corners, photo, f * long))
    .reduce((a, b) => (Math.abs(b.skew) < Math.abs(a.skew) ? b : a));
}

const area = (q: Corners) =>
  Math.abs((q[0][0] - q[2][0]) * (q[1][1] - q[3][1]) - (q[1][0] - q[3][0]) * (q[0][1] - q[2][1])) /
  2;

/** A slab holds many rectangles: its label, the card, ridges in the plastic. The largest one that is well seen is the case. */
export function findOutline(proxy: Raster): Detection | undefined {
  const quads = findFigures(proxy);
  const whole = quads.filter((q) => Math.min(...q.support) > 0.7);
  return (whole.length > 0 ? whole : quads).reduce<Detection | undefined>(
    (a, b) => (!a || area(b.corners) > area(a.corners) ? b : a),
    undefined,
  );
}
