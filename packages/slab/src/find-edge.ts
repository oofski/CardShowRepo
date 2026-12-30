/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';

import { type Around, type Raster, rectangleToCorners } from './geometry.ts';

// Finds the edge of a shadow. Across it all colours lose the same share of their light, whatever is printed there, and it
// goes on past the rim of the card, where nothing is printed. Print does neither.

/** Cells across the card. One is 0.26 mm. */
const ACROSS = 240;
const MARGIN = 48;
/** So many places of the photo make one cell, in each direction. */
const SAMPLES = 3;
/** The least light that counts. Below it there is only noise. */
export const FLOOR = 0.002;
/** The same where many cells are looked at together, so that noise matters less than the right share. */
export const FINE_FLOOR = 0.0006;

const LINEAR = Float32Array.from({ length: 256 }, (_, v) =>
  v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4,
);

/** What was seen last on each photo. The app asks about the light of a photo, and then makes the picture of it. */
const seen = new WeakMap<Raster, { where: string; around: Around }>();

/** The card and what is next to it, from any photo of it that is large enough for a look. */
export function lookAround(photo: Raster, corners: Corners, aspect: number): Around {
  const where = [...corners.flat(), aspect].join();
  const last = seen.get(photo);
  if (last?.where === where) return last.around;
  const around = readAround(photo, corners, aspect);
  seen.set(photo, { where, around });
  return around;
}

function readAround(photo: Raster, corners: Corners, aspect: number): Around {
  const across = ACROSS;
  const down = Math.round((ACROSS * aspect) / 3) * 3;
  const columns = across + 2 * MARGIN;
  const rows = down + 2 * MARGIN;
  const [a, b, c, d, e, f, g, h] = rectangleToCorners(across, down, corners);
  const cells = new Float32Array(columns * rows * 3);
  const { data, width, height } = photo;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let n = 0;
      for (let j = 0; j < SAMPLES; j += 1) {
        const v = y - MARGIN + (j + 0.5) / SAMPLES;
        for (let i = 0; i < SAMPLES; i += 1) {
          const u = x - MARGIN + (i + 0.5) / SAMPLES;
          const away = g * u + h * v + 1;
          const px = (a * u + b * v + c) / away;
          const py = (d * u + e * v + f) / away;
          if (!(px >= 0 && py >= 0 && px < width && py < height)) continue;
          const from = (Math.trunc(py) * width + Math.trunc(px)) * 3;
          red += LINEAR[data[from]!]!;
          green += LINEAR[data[from + 1]!]!;
          blue += LINEAR[data[from + 2]!]!;
          n += 1;
        }
      }
      const at = (y * columns + x) * 3;
      cells[at] = n === 0 ? -1 : red / n;
      cells[at + 1] = n === 0 ? -1 : green / n;
      cells[at + 2] = n === 0 ? -1 : blue / n;
    }
  }
  return { cells, across, down, margin: MARGIN };
}

/** How light the lightest things next to the card are, 0 to 1. */
export function lightBeside({ cells, across, down, margin }: Around): number {
  const columns = across + 2 * margin;
  const lights: number[] = [];
  for (let y = 1; y < down + 2 * margin; y += 3) {
    for (let x = 1; x < columns; x += 3) {
      const isCard =
        x > margin - 3 && y > margin - 3 && x < margin + across + 3 && y < margin + down + 3;
      const at = (y * columns + x) * 3;
      if (isCard || cells[at]! < 0) continue;
      lights.push(0.2126 * cells[at]! + 0.7152 * cells[at + 1]! + 0.0722 * cells[at + 2]!);
    }
  }
  lights.sort((a, b) => a - b);
  return lights[Math.floor(lights.length * 0.97)] ?? 0;
}

/** Light, red, green and blue as logarithms. The same share less is the same difference then. */
export interface Logs {
  columns: number;
  rows: number;
  /** So many cells of Around are one here. */
  size: number;
  values: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** 1: on the card, 2: next to it, 0: on its rim or not on the photo. */
  zone: Uint8Array;
}
/** Sums of all cells above and to the left, so that any mean needs four of them only. */
interface Sums {
  around: Around;
  wide: number;
  high: number;
  /** Red, green, blue, and how many are not on the photo. */
  values: Float64Array;
}
export function sumsOf(around: Around): Sums {
  const { cells, across, down, margin } = around;
  const wide = across + 2 * margin;
  const high = down + 2 * margin;
  const values = new Float64Array((wide + 1) * (high + 1) * 4);
  for (let y = 0; y < high; y += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let out = 0;
    for (let x = 0; x < wide; x += 1) {
      const from = (y * wide + x) * 3;
      if (cells[from]! < 0) out += 1;
      else {
        r += cells[from]!;
        g += cells[from + 1]!;
        b += cells[from + 2]!;
      }
      const at = ((y + 1) * (wide + 1) + x + 1) * 4;
      const above = at - (wide + 1) * 4;
      values[at] = values[above]! + r;
      values[at + 1] = values[above + 1]! + g;
      values[at + 2] = values[above + 2]! + b;
      values[at + 3] = values[above + 3]! + out;
    }
  }
  return { around, wide, high, values };
}

/** size: how many cells become one. reach: each value is the mean of so many cells to each side. */
export function logsOf(
  { around, wide, high, values: sums }: Sums,
  size: number,
  reach: number,
  floor = FLOOR,
): Logs {
  const { across, down, margin } = around;
  const columns = Math.floor(wide / size);
  const rows = Math.floor(high / size);
  const lights = [0, 1, 2].map(() => new Float32Array(columns * rows));
  const zone = new Uint8Array(columns * rows);
  const all = new Float32Array(columns * rows);
  const rim = reach === 0 && size > 1 ? 0.8 * size : reach + 1;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const left = x * size - reach;
      const top = y * size - reach;
      const right = (x + 1) * size + reach;
      const bottom = (y + 1) * size + reach;
      if (left < 0 || top < 0 || right > wide || bottom > high) continue;
      const a = (top * (wide + 1) + left) * 4;
      const b = (top * (wide + 1) + right) * 4;
      const c = (bottom * (wide + 1) + left) * 4;
      const d = (bottom * (wide + 1) + right) * 4;
      if (sums[d + 3]! - sums[b + 3]! - sums[c + 3]! + sums[a + 3]! > 0) continue;
      const count = (right - left) * (bottom - top);
      const red = (sums[d]! - sums[b]! - sums[c]! + sums[a]!) / count;
      const green = (sums[d + 1]! - sums[b + 1]! - sums[c + 1]! + sums[a + 1]!) / count;
      const blue = (sums[d + 2]! - sums[b + 2]! - sums[c + 2]! + sums[a + 2]!) / count;
      const at = y * columns + x;
      all[at] = Math.log(0.3 * red + 0.59 * green + 0.11 * blue + floor);
      lights[0]![at] = Math.log(red + floor);
      lights[1]![at] = Math.log(green + floor);
      lights[2]![at] = Math.log(blue + floor);
      const u = (x + 0.5) * size;
      const v = (y + 0.5) * size;
      const inside = Math.min(u - margin, v - margin, margin + across - u, margin + down - v);
      zone[at] = inside > rim ? 1 : inside < -rim ? 2 : 0;
    }
  }
  return { columns, rows, size, values: [all, lights[0]!, lights[1]!, lights[2]!], zone };
}

/**
 * A line, or a slight arc, across the picture: a point of it is `along` cells from its middle, and `off` + `bow` there.
 * `turn` is the direction across it. All in cells of Around, from the middle of the picture.
 */
export interface Path {
  turn: number;
  off: number;
  bow: number;
}
/** Half of the length over which a path bends by `bow`. */
const BEND = 0.6 * ACROSS;
export const bent = ({ off, bow }: Path, along: number) => off + bow * (1 - (along / BEND) ** 2);

export interface Edge extends Path {
  /** How far to both sides was looked: an index of STEPS. */
  step: number;
  /** How many times the light is another one, as a logarithm. */
  share: number;
  /** 0 to 1. */
  sure: number;
  /** It goes on past the rim at both ends. */
  isWhole: boolean;
  /** Where it begins next to the card, and how far it is seen from there: places along the path. */
  from: number;
  to: number;
}
/** How far to both sides of an edge is looked. From further away larger cells are enough. */
const STEPS = [
  { far: 3, size: 1, reach: 1 },
  { far: 6, size: 1, reach: 2 },
  { far: 12, size: 2, reach: 2 },
  { far: 24, size: 2, reach: 4 },
] as const;
/** A weaker shadow than 26% less light does not disturb. One of 15% does when a stronger one next to it is gone. */
export const LEAST = 0.3;
export const LEAST_LEFT = 0.16;
/** Below this a colour is only noise. */
const NO_COLOUR = Math.log(0.012);

/** What lies along a path: the difference between its two sides at each place, and whether all colours have it. */
interface Walk {
  length: number;
  share: Float32Array;
  isGrey: Uint8Array;
  zone: Uint8Array;
  light: Float32Array;
  along: Float32Array;
}
const newWalk = (length: number): Walk => ({
  length: 0,
  share: new Float32Array(length),
  isGrey: new Uint8Array(length),
  zone: new Uint8Array(length),
  light: new Float32Array(length),
  along: new Float32Array(length),
});

/** How a place fits to an edge that has this share. */
function fits(walk: Walk, at: number, share: number): number {
  const size = Math.abs(share);
  const here = walk.share[at]!;
  if (walk.isGrey[at] === 1 && Math.abs(here - share) < 0.08 + 0.11 * size) return 1;
  const part = here / share;
  return part < 0.4 ? -1 : part < 1.8 ? 0.2 : -0.1;
}

interface End {
  /** How well the edge is seen next to the card, and how well it goes on from there over the card. */
  outside: number;
  sure: number;
  share: number;
  /** The places in the walk where it begins and ends. */
  from: number;
  to: number;
}
/**
 * An edge that comes from next to the card at one end. samples: how many places next to the card count, and how many on
 * it are enough.
 */
function readEnd(
  walk: Walk,
  isFirst: boolean,
  samples: number,
  enough: number,
  least: number,
): End {
  const { length, zone, share } = walk;
  const none = { outside: -1, sure: 0, share: 0, from: 0, to: 0 };
  const step = isFirst ? 1 : -1;
  let start = isFirst ? 0 : length - 1;
  while (start >= 0 && start < length && zone[start] !== 1) start += step;
  let [sum, count] = [0, 0];
  for (let at = start - step; at >= 0 && at < length && count < samples; at -= step) {
    sum += share[at]!;
    count += 1;
  }
  if (count < 0.4 * samples) return none;
  const beside = sum / count;
  const size = Math.abs(beside);
  if (size < least) return none;
  let hits = 0;
  for (let at = start - step, n = 0; n < count; at -= step, n += 1) {
    const isSame = walk.isGrey[at] === 1 && Math.abs(share[at]! - beside) < 0.08 + 0.1 * size;
    hits += isSame ? 1 : Math.abs(share[at]!) < 0.4 * size ? -1 : -0.35;
  }
  const outside = hits / count;
  if (outside < 0.25) return { ...none, outside };
  // Foil gives back more of a lamp than the table does, so on the card the share can be a little another one.
  [sum, count] = [0, 0];
  for (let at = start; at >= 0 && at < length && count < 2.2 * samples; at += step) {
    if (zone[at] !== 1) continue;
    if (walk.isGrey[at] === 0 || Math.abs(share[at]! - beside) > 0.45 * size) continue;
    sum += share[at]!;
    count += 1;
  }
  if (count < 0.5 * samples) return { ...none, outside };
  const own = sum / count;
  // It has to begin at the rim, and to go a good way into the card. Print that happens to meet a thing next to it does not.
  let [points, most, far, near, place, to] = [0, 0, 1, 0, 0, start];
  const first = Math.round(0.6 * samples);
  for (let at = start; at >= 0 && at < length; at += step) {
    if (zone[at] !== 1) continue;
    place += 1;
    points += fits(walk, at, own);
    if (points > most) {
      most = points;
      far = place;
      to = at;
    }
    if (place === first) near = points / first;
  }
  const sure = Math.min(outside, 0.1 + 1.4 * near, most / enough, (2 * most) / far);
  return { outside, sure: Math.max(0, sure), share: own, from: start, to };
}

/** How far to both sides the first look goes, how far apart its paths lie, in its cells, in how many directions, and bent how far. */
const FIRST_STEPS = [
  { far: 1.5, apart: 1.5, turns: 30, bows: [0, -13, 13] },
  { far: 3, apart: 2, turns: 30, bows: [0, -13, 13] },
  { far: 6, apart: 2, turns: 36, bows: [0, -8, 8, -18, 18] },
];

/** Edges with cells of 0.8 mm, the surest first. Quick: only where something is seen next to the card it looks on. */
function firstLook(sums: Sums, least: number): Edge[] {
  const { columns, rows, size, values, zone } = logsOf(sums, 3, 0);
  const [all, red, green, blue] = values;
  const long = Math.ceil(Math.hypot(columns, rows) / 2);
  const wide = sums.around.across / size;
  const high = sums.around.down / size;
  const share = new Float32Array(columns * rows);
  const at = new Uint8Array(columns * rows);
  const length = 2 * long + 1;
  const walk = newWalk(length);
  const [xs, ys] = [new Float32Array(length), new Float32Array(length)];
  const [heads, tails] = [new Float32Array(length), new Float32Array(length)];
  const found: Edge[] = [];
  for (const [step, { far, apart, turns, bows }] of FIRST_STEPS.entries()) {
    for (let index = 0; index < turns; index += 1) {
      const turn = (index * Math.PI) / turns;
      const [nx, ny] = [Math.cos(turn), Math.sin(turn)];
      const [dx, dy] = [Math.round(far * nx), Math.round(far * ny)];
      const across = dy * columns + dx;
      let seen = 0;
      at.fill(0);
      for (let y = Math.abs(dy); y < rows - Math.abs(dy); y += 1) {
        for (let x = Math.abs(dx); x < columns - Math.abs(dx); x += 1) {
          const p = (y + dy) * columns + x + dx;
          const q = (y - dy) * columns + x - dx;
          if (zone[p] === 0 || zone[p] !== zone[q]) continue;
          const o = y * columns + x;
          at[o] = zone[p]!;
          const here = all[p]! - all[q]!;
          share[o] = here;
          if (zone[p] === 2 && Math.abs(here) > 0.7 * least) seen += 1;
        }
      }
      // A calm table has no edge in this direction.
      if (seen < 6) continue;
      for (const bow of bows) {
        for (let k = 0; k < length; k += 1) {
          const along = k - long;
          const away = bow * (1 - (along / (BEND / size)) ** 2);
          xs[k] = columns / 2 + away * nx - along * ny;
          ys[k] = rows / 2 + away * ny + along * nx;
        }
        // Only paths over the card.
        const half = (Math.abs(nx) * wide + Math.abs(ny) * high) / 2;
        for (let off = -half - Math.max(0, bow); off < half - Math.min(0, bow); off += apart) {
          const right = off * nx;
          const lower = off * ny;
          // From both ends to the rim of the card. Most paths show nothing there, and are not walked any further.
          let head = 0;
          let from = 0;
          for (; from < length; from += 1) {
            const x = xs[from]! + right;
            const y = ys[from]! + lower;
            if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
            const o = Math.trunc(y) * columns + Math.trunc(x);
            if (at[o] === 1) break;
            if (at[o] === 2) heads[head++] = share[o]!;
          }
          if (from === length) continue;
          let tail = 0;
          let to = length - 1;
          for (; to > from; to -= 1) {
            const x = xs[to]! + right;
            const y = ys[to]! + lower;
            if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
            const o = Math.trunc(y) * columns + Math.trunc(x);
            if (at[o] === 1) break;
            if (at[o] === 2) tails[tail++] = share[o]!;
          }
          if (!showsSomething(heads, head, least) && !showsSomething(tails, tail, least)) continue;
          let count = 0;
          for (let k = 0; k < length; k += 1) {
            const x = xs[k]! + right;
            const y = ys[k]! + lower;
            if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
            const o = Math.trunc(y) * columns + Math.trunc(x);
            if (at[o] === 0) continue;
            walk.share[count] = share[o]!;
            walk.isGrey[count] = isSameShare(red, green, blue, o + across, o - across, share[o]!)
              ? 1
              : 0;
            walk.zone[count] = at[o]!;
            count += 1;
          }
          if (count < 25) continue;
          walk.length = count;
          for (const isFirst of [true, false]) {
            const end = readEnd(walk, isFirst, 11, 27, least);
            const sure = end.sure - 0.004 * Math.abs(bow);
            if (sure <= 0.15) continue;
            const path = { turn, off: off * size, bow: bow * size };
            found.push({ ...path, step, share: end.share, sure, isWhole: false, from: 0, to: 0 });
          }
        }
      }
    }
  }
  return found.sort((a, b) => b.sure - a.sure);
}
/** Whether the last places before the card have an edge: nearly all of them about the same one. */
function showsSomething(shares: Float32Array, count: number, least: number): boolean {
  const first = Math.max(0, count - 11);
  if (count < 5) return false;
  let sum = 0;
  for (let k = first; k < count; k += 1) sum += shares[k]!;
  const mean = sum / (count - first);
  const size = Math.abs(mean);
  if (size < least) return false;
  let hits = 0;
  for (let k = first; k < count; k += 1) {
    if (Math.abs(shares[k]! - mean) < 0.08 + 0.1 * size) hits += 1;
  }
  return hits > 0.4 * (count - first);
}

function isSameShare(
  red: Float32Array,
  green: Float32Array,
  blue: Float32Array,
  p: number,
  q: number,
  share: number,
): boolean {
  return (
    hasShare(red[p]!, red[q]!, share) &&
    hasShare(green[p]!, green[q]!, share) &&
    hasShare(blue[p]!, blue[q]!, share)
  );
}
function hasShare(first: number, second: number, share: number): boolean {
  if (first < NO_COLOUR && second < NO_COLOUR) return true;
  const part = (first - second) / share;
  // In the dark a colour cannot lose all of its share any more.
  if ((first < NO_COLOUR || second < NO_COLOUR) && part > 0.3 && part < 1) return true;
  return Math.abs(first - second - share) < 0.095 + 0.08 * Math.abs(share);
}

/** Two starts that mean the same edge. */
function isNear(a: Path, b: Path): boolean {
  let turn = Math.abs(a.turn - b.turn);
  let sign = 1;
  if (turn > Math.PI / 2) {
    turn = Math.PI - turn;
    sign = -1;
  }
  return turn < 0.25 && Math.abs(a.off + 0.6 * a.bow - sign * (b.off + 0.6 * b.bow)) < 21;
}

/** Walks along a path on the fine cells, every second one of them. */
function walkAlong(logs: Logs, path: Path, far: number, walk: Walk): Walk {
  const { columns, rows, size: cell, values, zone } = logs;
  const [all, red, green, blue] = values;
  const wide = columns * cell;
  const high = rows * cell;
  const long = Math.ceil(Math.hypot(wide, high) / 2);
  const [nx, ny] = [Math.cos(path.turn), Math.sin(path.turn)];
  let length = 0;
  for (let along = -long; along <= long; along += 2) {
    const away = bent(path, along);
    const slope = (-2 * path.bow * along) / BEND ** 2;
    const size = far / Math.hypot(1, slope);
    const dx = (nx + slope * ny) * size;
    const dy = (ny - slope * nx) * size;
    const x = wide / 2 + away * nx - along * ny;
    const y = high / 2 + away * ny + along * nx;
    if (Math.min(x + dx, x - dx, y + dy, y - dy) < 0) continue;
    if (Math.max(x + dx, x - dx) >= wide || Math.max(y + dy, y - dy) >= high) continue;
    const p = Math.trunc((y + dy) / cell) * columns + Math.trunc((x + dx) / cell);
    const q = Math.trunc((y - dy) / cell) * columns + Math.trunc((x - dx) / cell);
    if (zone[p] === 0 || zone[p] !== zone[q]) continue;
    const share = all[p]! - all[q]!;
    walk.share[length] = share;
    walk.isGrey[length] = isSameShare(red, green, blue, p, q, share) ? 1 : 0;
    walk.zone[length] = zone[p]!;
    walk.light[length] = Math.max(all[p]!, all[q]!);
    walk.along[length] = along;
    length += 1;
  }
  walk.length = length;
  return walk;
}

/** How many places of an edge are not of the kind of print that most of them are. A line between two colours has none. */
function otherPrint(walk: Walk, share: number): number {
  const lights: number[] = [];
  for (let at = 0; at < walk.length; at += 1) {
    if (walk.zone[at] === 1 && fits(walk, at, share) === 1) lights.push(walk.light[at]!);
  }
  lights.sort((a, b) => a - b);
  let most = 0;
  for (let from = 0, to = 0; to < lights.length; to += 1) {
    while (lights[to]! - lights[from]! > 0.3) from += 1;
    most = Math.max(most, to - from + 1);
  }
  return lights.length - most;
}

/** Edges of shadows, the surest first. Empty: there is none. */
export function findEdges(around: Around, least: number): Edge[] {
  const sums = sumsOf(around);
  const starts: Edge[] = [];
  for (const one of firstLook(sums, least)) {
    if (starts.length >= STARTS) break;
    if (!starts.some((start) => isNear(start, one))) starts.push(one);
  }
  if (starts.length === 0) return [];
  const logs = STEPS.map(({ size, reach }) => logsOf(sums, size, reach));
  const walk = newWalk(1_000);
  const look = (path: Path, step: number): Edge => {
    walkAlong(logs[step]!, path, STEPS[step]!.far, walk);
    const ends = [readEnd(walk, true, 16, 40, least), readEnd(walk, false, 16, 40, least)] as const;
    const best = ends[0].sure > ends[1].sure ? ends[0] : ends[1];
    const sure = Math.max(0, best.sure - 0.002 * Math.abs(path.bow));
    const isWhole = Math.min(ends[0].outside, ends[1].outside) > 0.25;
    const [from, to] = [walk.along[best.from]!, walk.along[best.to]!];
    return { ...path, step, share: best.share, sure, isWhole, from, to };
  };
  const best = (edges: readonly Edge[]) => edges.reduce((a, b) => (b.sure > a.sure ? b : a));
  const near = starts.map((start) => {
    const steps = [
      [0, 1],
      [0, 1, 2],
      [1, 2, 3],
    ][start.step]!;
    return best(
      steps.flatMap((step) =>
        [-6, -3, 0, 3, 6].flatMap((off) =>
          [-0.045, 0, 0.045].map((turn) =>
            look({ turn: start.turn + turn, off: start.off + off, bow: start.bow }, step),
          ),
        ),
      ),
    );
  });
  const edges = near
    .sort((a, b) => b.sure - a.sure)
    .slice(0, REFINED)
    .map((start) => {
      let edge = start;
      for (let size = 6; size >= 1.5; size /= 2) {
        for (let isBetter = true; isBetter;) {
          const next = best(
            MOVES.map(([turn, off, bow]) =>
              look(
                {
                  turn: edge.turn + turn * size * 0.007,
                  off: edge.off + off * size,
                  bow: edge.bow + bow * size,
                },
                edge.step,
              ),
            ),
          );
          isBetter = next.sure > edge.sure + 1e-6;
          if (isBetter) edge = next;
        }
      }
      // The edge of a shadow is there from further away or from closer by, too. Things that only meet by chance are not.
      const again = best(
        [edge.step - 1, edge.step + 1]
          .filter((step) => step in STEPS)
          .flatMap((step) =>
            [-8, -4, 0, 4, 8].flatMap((off) =>
              [-0.03, 0, 0.03].flatMap((turn) =>
                [-12, 0, 12].map((bow) =>
                  look({ turn: edge.turn + turn, off: edge.off + off, bow: edge.bow + bow }, step),
                ),
              ),
            ),
          ),
      );
      walkAlong(logs[edge.step]!, edge, STEPS[edge.step]!.far, walk);
      const onCard = walk.zone.subarray(0, walk.length).filter((zone) => zone === 1).length;
      const kinds = otherPrint(walk, edge.share);
      const weight = onCard < 50 ? 0 : edge.isWhole ? 1.3 : kinds < 4 ? 0.3 : 1;
      return { ...edge, sure: Math.min(edge.sure, again.sure + 0.1) * weight };
    });
  return edges.filter(({ sure }) => sure > 0).sort((a, b) => b.sure - a.sure);
}
/** So many edges are looked at again, and so many of them closely. */
const STARTS = 16;
const REFINED = 8;
const MOVES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, -1],
  [0, -1, 1],
] as const;
