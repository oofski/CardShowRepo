/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Raster } from './geometry.ts';
import { type Grid, neighbours } from './spots.ts';

// The print of two photos can be the same, and the second one still be of no use: another version of the card, whose
// border has another colour, a blurred photo, or a finger over the place. These functions look for that.

/** For a colour of the second photo: how it has to be made lighter or darker to look like the first one. */
export interface Tone {
  times: number;
  plus: number;
}

/** A straight line through the pairs, without the three tenths that fit least. */
export function toneOf(pairs: readonly (readonly [first: number, second: number])[]): Tone {
  let tone: Tone = { times: 1, plus: 0 };
  let used = pairs;
  for (let round = 0; round < 4; round += 1) {
    let [n, sx, sy, sxx, sxy] = [1e-9, 0, 0, 0, 0];
    for (const [y, x] of used) {
      n += 1;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
    }
    const spread = sxx / n - (sx / n) ** 2;
    const times =
      spread < 30 ? 1 : Math.max(0.4, Math.min(2.5, (sxy / n - (sx * sy) / n / n) / spread));
    tone = { times, plus: sy / n - (times * sx) / n };
    const off = ([y, x]: readonly [number, number]) => Math.abs(y - x * tone.times - tone.plus);
    const usual = Float32Array.from(pairs, off).sort()[Math.floor(pairs.length * 0.7)] ?? 0;
    used = pairs.filter((pair) => off(pair) <= usual);
  }
  return tone;
}

/** Two values that say which colour it is, whatever the light: red against green, and blue against green. */
type Tint = readonly [red: number, blue: number];
const NONE: Tint = [0, 0];
const far = ([a, b]: Tint, [c, d]: Tint) => Math.hypot(a - c, b - d);

/** The mean of some tints, how far they usually are from it, and how far across the way in which they mostly change. */
function middle(tints: readonly Tint[]): { tint: Tint; spread: number; across: number } {
  let [red, blue, rr, bb, rb] = [0, 0, 0, 0, 0];
  for (const [r, b] of tints) {
    red += r / tints.length;
    blue += b / tints.length;
    rr += (r * r) / tints.length;
    bb += (b * b) / tints.length;
    rb += (r * b) / tints.length;
  }
  const [reds, blues, both] = [rr - red * red, bb - blue * blue, rb - red * blue];
  const least = (reds + blues) / 2 - Math.hypot((reds - blues) / 2, both);
  return {
    tint: [red, blue],
    spread: Math.sqrt(Math.max(0, reds + blues)),
    across: Math.sqrt(Math.max(0, least)),
  };
}

/** So far apart are two colours that nobody takes for the same. */
const ANOTHER = 25;

/**
 * Whether the second photo shows the card in other colours, as another version of it has them (a parallel). Then all of
 * one colour has become another one: a pink border is gold. The light of a room changes all colours by one rule, which is
 * in the tones already. The rainbow of a foil card goes slowly over it, whatever the print is.
 */
export function hasOtherColours(
  first: Grid,
  /** Two values for each colour of a cell: of the first photo, and of the second one in the tone of the first. */
  toned: (cell: number, colour: number) => readonly [number, number],
  cells: readonly number[],
): boolean {
  const bright = Float32Array.from(cells, (cell) => {
    const at = cell * 3;
    return (first.colour[at]! + first.colour[at + 1]! + first.colour[at + 2]!) / 3;
  }).sort();
  // In a dark photo colours are nearer to each other.
  const light = Math.max(60, bright[Math.floor(bright.length * 0.95)] ?? 0) / 230;
  const known = cells.map((cell) => {
    const [r, g, b] = [toned(cell, 0), toned(cell, 1), toned(cell, 2)];
    const tint = (which: 0 | 1): Tint => [
      (r[which] - g[which]) / light,
      (b[which] - g[which]) / light,
    ];
    return { cell, was: tint(0), is: tint(1), sum: (r[0] + g[0] + b[0]) / light };
  });
  const change = new Map<number, Tint>();
  const groups = new Map<string, Tint[]>();
  for (const { cell, was, is, sum } of known) {
    // Uneven light and the phone itself make a colour stronger or weaker, and it is still the same one.
    const strength = (was[0] * is[0] + was[1] * is[1]) / Math.max(1, far(is, NONE) ** 2);
    const times = Math.max(0.65, Math.min(1.5, strength));
    const one: Tint = [was[0] - times * is[0], was[1] - times * is[1]];
    change.set(cell, one);
    const name = [was[0] / 50, was[1] / 50, sum / 240].map(Math.round).join();
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [one]);
    else group.push(one);
  }
  let other = 0;
  for (const group of groups.values()) {
    if (group.length < 0.01 * known.length) continue;
    const { tint: mean, spread } = middle(group);
    const away = far(mean, NONE);
    if (away > ANOTHER && spread < 0.6 * away) other += group.length;
  }
  return other > 0.09 * known.length && !isRainbow(first, change);
}

/** Whether the change of the colours goes step by step over the card, and round as the colours of a rainbow do. */
function isRainbow(grid: Grid, change: ReadonlyMap<number, Tint>): boolean {
  const around = neighbours(grid);
  const seen = new Set<number>();
  let slow = 0;
  for (const start of change.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const area = [start];
    for (let next = 0; next < area.length; next += 1) {
      const here = change.get(area[next]!)!;
      for (const cell of around(area[next]!)) {
        const there = change.get(cell);
        if (there === undefined || seen.has(cell) || far(here, there) > 12) continue;
        seen.add(cell);
        area.push(cell);
      }
    }
    if (area.length < 0.03 * change.size) continue;
    const { across } = middle(area.map((cell) => change.get(cell)!));
    if (across > 0.75 * ANOTHER) slow += area.length;
  }
  return slow > 0.25 * change.size;
}

/** A square of both plates in grey, `size` pixels wide, with the print of the second one where the first one has it. */
export type Pair = readonly [first: Float32Array, second: Float32Array];

/**
 * How much of the fine print of the first photo the second one has, 0 to 1, next to how much of the large print. A moving
 * hand blurs one direction only, and the worse one counts. The grain of the camera is another one in each photo, so it
 * does not count.
 */
export function sharpnessOf(pairs: readonly Pair[], size: number): number {
  const rim = 12;
  const shares = [1, size].map((next) => {
    let [fine, fineOwn, large, largeOwn] = [0, 0, 0, 0];
    for (const [first, second] of pairs) {
      const [a, b] = [first, second].map((values) =>
        [1, 4, 12].map((reach) => runs(values, size, next, reach)),
      ) as [Float32Array[], Float32Array[]];
      for (let y = rim; y < size - rim; y += 1) {
        for (let x = rim; x < size - rim; x += 1) {
          const at = y * size + x;
          const wide = a[1]![at]! - a[2]![at]!;
          large += wide * (b[1]![at]! - b[2]![at]!);
          largeOwn += wide * wide;
          // Only where there is print and not plain paper.
          if (Math.abs(a[0]![at]! - a[1]![at]!) < 6) continue;
          const thin = first[at]! - a[0]![at]!;
          fine += thin * (second[at]! - b[0]![at]!);
          fineOwn += thin * thin;
        }
      }
    }
    // Without print in this direction nothing can be said about it.
    if (fineOwn < 2_000 || largeOwn < 2_000) return 1;
    return fine / fineOwn / Math.max(0.1, large / largeOwn);
  });
  return Math.min(...shares);
}

/** How hard the edges of the print of a straight card are, whatever their contrast. The grain does not count. */
export function hardnessOf({ data, width, height }: Raster): number {
  const line = width * 3;
  /** The largest steps of brightness over so many pixels, without the last few in a hundred. */
  const steps = (reach: number) => {
    const counts = new Int32Array(256);
    let all = 0;
    // Green is most of the brightness, and every second row tells as much.
    for (let y = 6; y < height - 6; y += 2) {
      for (let at = (y * width + 6) * 3 + 1; at < ((y + 1) * width - 6) * 3; at += 3) {
        const across = Math.abs(data[at]! - data[at + 3 * reach]!);
        const down = Math.abs(data[at]! - data[at + line * reach]!);
        counts[Math.max(across, down)]! += 1;
        all += 1;
      }
    }
    let step = 255;
    for (let seen = counts[255]!; step > 0 && seen < 0.02 * all;) seen += counts[--step]!;
    return step;
  };
  return steps(1) / Math.max(1, steps(6));
}

/** The means of 2 x reach + 1 values next to each other, `next` apart in memory. At the rim they are of no use. */
function runs(values: Float32Array, size: number, next: number, reach: number): Float32Array {
  const line = next === 1 ? size : 1;
  const out = new Float32Array(values.length);
  for (let row = 0; row < size; row += 1) {
    let sum = 0;
    for (let k = 0; k < size; k += 1) {
      sum += values[row * line + k * next]!;
      if (k > 2 * reach) sum -= values[row * line + (k - 2 * reach - 1) * next]!;
      if (k >= 2 * reach) out[row * line + (k - reach) * next] = sum / (2 * reach + 1);
    }
  }
  return out;
}
