/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';

import { areUsable } from './find-slab.ts';
import { type Matrix, project, type Raster, rectangleToCorners } from './geometry.ts';
import { type Grid, findSpots, readGrid, type Spot } from './spots.ts';
import { plateSize } from './shape.ts';

// A light covers a part of a card, and a second photo of the same side shows what lies under it. Both are lined up by
// the print of the card, and only the covered places are filled. Every pixel comes from one of the two photos.

/** Why nothing was filled. */
export type FillProblem =
  /** It is another card or its other side, or too little of it is seen. */
  | 'other_card'
  /** It is the same card, but bent or blurred, so that the print would not meet. */
  | 'not_aligned'
  /** The second photo has light on the same place. */
  | 'same_place';
export type Filled = { photo: Raster; left: readonly Spot[] } | { problem: FillProblem };

/** The plates are compared at this share of their size. */
const SCALE = 0.5;
/** A grey picture in which the light plays no role: only how a place differs from what is around it. */
interface Relief {
  width: number;
  height: number;
  data: Float32Array;
}

/** Half the size, each pixel the mean of four, so that fine print does not flicker when it is made smaller. */
export function halve({ data, width, height }: Raster): Raster {
  const [w, h] = [width >> 1, height >> 1];
  const out = new Uint8Array(w * h * 3);
  const row = width * 3;
  for (let y = 0; y < h; y += 1) {
    let from = 2 * y * row;
    let to = y * w * 3;
    for (let x = 0; x < w; x += 1, from += 6, to += 3) {
      for (let c = 0; c < 3; c += 1) {
        const at = from + c;
        out[to + c] = (data[at]! + data[at + 3]! + data[at + row]! + data[at + row + 3]! + 2) >> 2;
      }
    }
  }
  return { data: out, width: w, height: h, channels: 3 };
}
const half = (corners: Corners): Corners =>
  corners.map(([x, y]) => [x / 2, y / 2]) as unknown as Corners;

/** The straight card, only to compare two of them. warp() is more exact, and takes four times as long. */
function flatten(photo: Raster, corners: Corners, width: number, height: number): Raster {
  const { data, width: w, height: h } = photo;
  const [a, b, c, d, e, f, g, k] = rectangleToCorners(width, height, corners);
  const out = new Uint8Array(width * height * 3);
  let to = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, to += 3) {
      const [u, v] = [x + 0.5, y + 0.5];
      const away = g * u + k * v + 1;
      const px = Math.max(0, Math.min(w - 1.001, (a * u + b * v + c) / away - 0.5));
      const py = Math.max(0, Math.min(h - 1.001, (d * u + e * v + f) / away - 0.5));
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      const fx = px - ix;
      const fy = py - iy;
      const i = (iy * w + ix) * 3;
      const j = i + w * 3;
      for (let n = 0; n < 3; n += 1) {
        const top = data[i + n]! * (1 - fx) + data[i + 3 + n]! * fx;
        const bottom = data[j + n]! * (1 - fx) + data[j + 3 + n]! * fx;
        out[to + n] = top * (1 - fy) + bottom * fy + 0.5;
      }
    }
  }
  return { data: out, width, height, channels: 3 };
}

/** The mean of the square around each place. */
function means(values: Float32Array, width: number, height: number, reach: number): Float32Array {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += values[y * width + x]!;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1]! + row;
    }
  }
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y += 1) {
    const [top, bottom] = [Math.max(0, y - reach), Math.min(height, y + reach + 1)];
    for (let x = 0; x < width; x += 1) {
      const [left, right] = [Math.max(0, x - reach), Math.min(width, x + reach + 1)];
      const sum =
        sums[bottom * (width + 1) + right]! -
        sums[top * (width + 1) + right]! -
        sums[bottom * (width + 1) + left]! +
        sums[top * (width + 1) + left]!;
      out[y * width + x] = sum / ((bottom - top) * (right - left));
    }
  }
  return out;
}

function reliefOf({ data, width, height }: Raster): Relief {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i += 1) {
    grey[i] = 0.299 * data[i * 3]! + 0.587 * data[i * 3 + 1]! + 0.114 * data[i * 3 + 2]!;
  }
  const mean = means(grey, width, height, 12);
  const off = grey.map((value, i) => (value - mean[i]!) ** 2);
  const spread = means(off, width, height, 12);
  return { width, height, data: grey.map((v, i) => (v - mean[i]!) / (Math.sqrt(spread[i]!) + 5)) };
}
function smaller({ width, height, data }: Relief, times: number): Relief {
  const [w, h] = [Math.floor(width / times), Math.floor(height / times)];
  const out = new Float32Array(w * h);
  for (let y = 0; y < h * times; y += 1) {
    for (let x = 0; x < w * times; x += 1) {
      const to = Math.floor(y / times) * w + Math.floor(x / times);
      out[to]! += data[y * width + x]! / times ** 2;
    }
  }
  return { width: w, height: h, data: out };
}

/** How alike a square of the first is to one of the second that is so far away. 1: the same. */
function match(a: Relief, b: Relief, x: number, y: number, size: number, dx: number, dy: number) {
  const { data: first, width } = a;
  const { data: second, width: across } = b;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  // Every second row of a large square tells as much.
  const step = size > 24 ? 2 : 1;
  for (let v = y; v < y + size; v += step) {
    let i = v * width + x;
    let j = (v + dy) * across + x + dx;
    for (const end = i + size; i < end; i += 1, j += 1) {
      const p = first[i]!;
      const q = second[j]!;
      ab += p * q;
      aa += p * p;
      bb += q * q;
    }
  }
  return ab / Math.sqrt(aa * bb + 1e-6);
}

/** Where a square of the first photo lies in the second one. */
interface Block {
  x: number;
  y: number;
  dx: number;
  dy: number;
  alike: number;
  /** Whether it can only be there. Along a straight line every place looks the same. */
  isClear: boolean;
}

/** The best place within `reach`, as exact as the squares next to it tell. */
function findBlock(
  a: Relief,
  b: Relief,
  { x, y, size }: { x: number; y: number; size: number },
  [fromX, fromY]: readonly [number, number],
  reach: number,
): Block | undefined {
  const side = 2 * reach + 1;
  const scores = new Float32Array(side * side).fill(-1);
  let best = 0;
  for (let j = 0; j < side; j += 1) {
    for (let i = 0; i < side; i += 1) {
      const [dx, dy] = [fromX + i - reach, fromY + j - reach];
      if (x + dx < 0 || y + dy < 0 || x + dx + size > b.width || y + dy + size > b.height) continue;
      const score = match(a, b, x, y, size, dx, dy);
      scores[j * side + i] = score;
      if (score > scores[best]!) best = j * side + i;
    }
  }
  if (scores[best]! <= 0) return undefined;
  const [i, j] = [best % side, Math.floor(best / side)];
  const exact = (before: number, here: number, after: number) => {
    const bend = before - 2 * here + after;
    return bend < 0 && before > -1 && after > -1 ? (before - after) / (2 * bend) : 0;
  };
  const at = (u: number, v: number) =>
    u < 0 || v < 0 || u >= side || v >= side ? -1 : scores[v * side + u]!;
  return {
    x: x + size / 2,
    y: y + size / 2,
    dx: fromX + i - reach + exact(at(i - 1, j), at(i, j), at(i + 1, j)),
    dy: fromY + j - reach + exact(at(i, j - 1), at(i, j), at(i, j + 1)),
    alike: scores[best]!,
    isClear: [at(i - 2, j), at(i + 2, j), at(i, j - 2), at(i, j + 2)].every(
      (score) => score < scores[best]! - 0.04,
    ),
  };
}

/** Solves a small system of equations. */
function solve(matrix: number[][], right: number[]): number[] {
  const rows = matrix.map((row, i) => [...row, right[i]!]);
  const n = rows.length;
  for (let k = 0; k < n; k += 1) {
    let pivot = k;
    for (let i = k + 1; i < n; i += 1)
      if (Math.abs(rows[i]![k]!) > Math.abs(rows[pivot]![k]!)) pivot = i;
    [rows[k], rows[pivot]] = [rows[pivot]!, rows[k]!];
    for (let i = 0; i < n; i += 1) {
      if (i === k) continue;
      const share = rows[i]![k]! / (rows[k]![k]! || 1e-12);
      for (let j = k; j <= n; j += 1) rows[i]![j]! -= share * rows[k]![j]!;
    }
  }
  return rows.map((row, i) => row[n]! / (row[i]! || 1e-12));
}

type Move = (x: number, y: number) => readonly [dx: number, dy: number];

/**
 * How the second plate lies on the first one. The corners of both are off by some pixels, which bends a plate in eight
 * ways. What is left near a place is taken from the squares around it, because a card in a sleeve is never quite flat.
 */
function fitMove(
  blocks: readonly Block[],
  width: number,
  height: number,
): { move: Move; good: ReadonlySet<Block> } {
  const rowsOf = (x: number, y: number) => {
    const [u, v] = [x / width - 0.5, y / height - 0.5];
    return [
      [1, u, v, 0, 0, 0, u * u, u * v],
      [0, 0, 0, 1, u, v, u * v, v * v],
    ] as const;
  };
  let weights = blocks.map(({ alike }) => alike);
  let bend: number[] = Array.from({ length: 8 }, () => 0);
  const plain: Move = (x, y) => {
    const [a, b] = rowsOf(x, y);
    return [
      a.reduce<number>((sum, value, i) => sum + value * bend[i]!, 0),
      b.reduce<number>((sum, value, i) => sum + value * bend[i]!, 0),
    ];
  };
  const offOf = ({ x, y, dx, dy }: Block) => {
    const [mx, my] = plain(x, y);
    return [dx - mx, dy - my] as const;
  };
  for (let round = 0; round < 12; round += 1) {
    const matrix = Array.from({ length: 8 }, (_, i) =>
      Array.from({ length: 8 }, (_unused, j) => (i === j ? (i === 0 || i === 3 ? 1e-6 : 0.02) : 0)),
    );
    const right = Array.from({ length: 8 }, () => 0);
    for (const [index, block] of blocks.entries()) {
      const weight = weights[index]!;
      for (const [k, row] of rowsOf(block.x, block.y).entries()) {
        const value = k === 0 ? block.dx : block.dy;
        for (let i = 0; i < 8; i += 1) {
          right[i]! += weight * row[i]! * value;
          for (let j = 0; j < 8; j += 1) matrix[i]![j]! += weight * row[i]! * row[j]!;
        }
      }
    }
    bend = solve(matrix, right);
    // Squares that say something else count less and less.
    const reach = Math.max(1, 8 / (round + 1));
    weights = blocks.map(
      (block) => block.alike / (1 + (Math.hypot(...offOf(block)) / reach) ** 2) ** 2,
    );
  }
  const good = blocks.filter((block) => Math.hypot(...offOf(block)) < 1.6);
  const near = good.map((block) => ({ ...block, off: offOf(block) }));
  const move: Move = (x, y) => {
    let [sum, sx, sy] = [0.3, 0, 0];
    for (const { x: u, y: v, off } of near) {
      const weight = Math.exp(-((u - x) ** 2 + (v - y) ** 2) / (2 * 60 ** 2));
      sum += weight;
      sx += weight * off[0];
      sy += weight * off[1];
    }
    const [mx, my] = plain(x, y);
    return [mx + sx / sum, my + sy / sum];
  };
  return { move, good: new Set(good) };
}

const BLOCK = 48;
/** How much print there is in a square of the relief. Plain paper has only the grain of the camera. */
function hasPrint({ width, data }: Relief, x: number, y: number): boolean {
  let sum = 0;
  for (let v = y; v < y + BLOCK; v += 1) {
    for (let u = x; u < x + BLOCK; u += 1) sum += data[v * width + u]! ** 2;
  }
  return sum > 0.35 * BLOCK * BLOCK;
}

interface Fit {
  move: Move;
  /** The squares with print, and whether the second photo has the same print there. */
  squares: { x: number; y: number; isSame: boolean }[];
}
/** The share of them, of those that lie near a place or of all. */
const shareOfSame = (squares: Fit['squares']): number =>
  squares.filter(({ isSame }) => isSame).length / Math.max(1, squares.length);
/** Lines the second plate up with the first one. */
function lineUp(a: Relief, b: Relief, isLit: (x: number, y: number) => boolean): Fit {
  const [small, other] = [smaller(a, 3), smaller(b, 3)];
  const blocks: Block[] = [];
  const strange: Fit['squares'] = [];
  for (let y = 0; y + BLOCK <= a.height; y += BLOCK * 0.75) {
    for (let x = 0; x + BLOCK <= a.width; x += BLOCK * 0.75) {
      if (isLit(x + BLOCK / 2, y + BLOCK / 2) || !hasPrint(a, x, y)) continue;
      // First with a ninth of the pixels and far around, then exactly.
      const place = { x: Math.round(x / 3), y: Math.round(y / 3), size: BLOCK / 3 };
      const rough = findBlock(small, other, place, [0, 0], 6);
      const from = [Math.round((rough?.dx ?? 0) * 3), Math.round((rough?.dy ?? 0) * 3)] as const;
      const block = findBlock(a, b, { x, y, size: BLOCK }, from, 2);
      if (block === undefined || block.alike < 0.45) {
        strange.push({ x: x + BLOCK / 2, y: y + BLOCK / 2, isSame: false });
      } else if (block.isClear) blocks.push(block);
    }
  }
  const { move, good } = fitMove(blocks, a.width, a.height);
  const known = blocks.map((block) => ({ x: block.x, y: block.y, isSame: good.has(block) }));
  return { move, squares: [...strange, ...known] };
}

/** Whether the first or the second photo has light at a cell, and the glow around it. */
function litCells({ columns, rows }: Grid, spots: readonly Spot[], glow: number): Uint8Array {
  const lit = new Uint8Array(columns * rows);
  for (const { cells } of spots) {
    for (const cell of cells) {
      const [x, y] = [cell % columns, Math.floor(cell / columns)];
      for (let v = Math.max(0, y - glow); v <= Math.min(rows - 1, y + glow); v += 1) {
        for (let u = Math.max(0, x - glow); u <= Math.min(columns - 1, x + glow); u += 1) {
          if ((u - x) ** 2 + (v - y) ** 2 <= glow * glow) lit[v * columns + u] = 1;
        }
      }
    }
  }
  return lit;
}

/** For each colour how the second photo has to be made lighter or darker to look like the first one. */
interface Tone {
  times: number;
  plus: number;
}
function toneOf(pairs: readonly (readonly [first: number, second: number])[]): Tone {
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

type Around = (cell: number) => number[];
const neighbours =
  ({ columns, rows }: Grid): Around =>
  (cell) => {
    const [x, y] = [cell % columns, Math.floor(cell / columns)];
    return [
      ...(x > 0 ? [cell - 1] : []),
      ...(x < columns - 1 ? [cell + 1] : []),
      ...(y > 0 ? [cell - columns] : []),
      ...(y < rows - 1 ? [cell + columns] : []),
    ];
  };

/** Grows outwards cell by cell. Gives for each cell after how many steps it was reached. */
function grow(
  cells: readonly number[],
  around: Around,
  most: number,
  isWanted: (cell: number, step: number) => boolean,
): Map<number, number> {
  const steps = new Map(cells.map((cell) => [cell, 0]));
  let front: readonly number[] = cells;
  for (let step = 1; step <= most; step += 1) {
    const next = new Set(front.flatMap(around));
    front = [...next].filter((cell) => !steps.has(cell) && isWanted(cell, step));
    for (const cell of front) steps.set(cell, step);
  }
  return steps;
}

/** The covered cells and their halo: as far as the first photo is lighter than the second one. */
function haloOf(spot: Spot, around: Around, lighter: Float32Array): number[] {
  const wide = Math.sqrt(spot.cells.length / Math.PI);
  const light = (cell: number) => {
    const known = [0, 1, 2]
      .map((c) => lighter[cell * 3 + c]!)
      .filter((value) => !Number.isNaN(value));
    return known.reduce((sum, value) => sum + value, 0) / Math.max(1, known.length);
  };
  const most = Math.round(5 + 1.8 * wide);
  return [...grow(spot.cells, around, most, (cell, step) => step <= 2 || light(cell) > 5).keys()];
}

/** The rim of a patch is so many cells wide, and in it the second photo comes in step by step. */
const SOFT = 3;

/**
 * All covered places together, because the halo of one light can reach into that of the next one. Four values for each
 * cell: what is added to the three colours of the second photo, so that they meet their surroundings, and its share: 0
 * where the first photo stays, 1 where only the second one counts.
 */
function patchFor(
  grid: Grid,
  covered: readonly number[],
  /** For each cell and colour how much lighter the first photo is. NaN where a colour is full and cannot tell. */
  lighter: Float32Array,
  /** Where one of the two has light that stays. */
  isOther: Uint8Array,
): Float32Array {
  const { columns, rows } = grid;
  const around = neighbours(grid);
  const steps = grow(covered, around, SOFT, () => true);
  const patch = [...steps.keys()];
  // At its rim the patch is as light as the first photo there, and in between it goes evenly from one side to the other.
  const plus = new Float32Array(columns * rows * 3);
  const rim = new Set(patch.flatMap(around).filter((cell) => !steps.has(cell)));
  const calm = (cell: number, c: number) => {
    const [x, y] = [cell % columns, Math.floor(cell / columns)];
    const values: number[] = [];
    for (let v = Math.max(0, y - 2); v <= Math.min(rows - 1, y + 2); v += 1) {
      for (let u = Math.max(0, x - 2); u <= Math.min(columns - 1, x + 2); u += 1) {
        const one = v * columns + u;
        if (!steps.has(one) && isOther[one] === 0) values.push(lighter[one * 3 + c]!);
      }
    }
    const known = values.filter((value) => !Number.isNaN(value)).sort((a, b) => a - b);
    return known[known.length >> 1];
  };
  const mean = [0, 0, 0];
  for (const cell of rim) {
    const colours = [0, 1, 2].map((c) => calm(cell, c));
    const others = colours.filter((value) => value !== undefined);
    const usual = others.reduce((sum, value) => sum + value, 0) / Math.max(1, others.length);
    for (const [c, value] of colours.entries()) {
      plus[cell * 3 + c] = value ?? usual;
      mean[c]! += (value ?? usual) / rim.size;
    }
  }
  for (const cell of patch) plus.set(mean, cell * 3);
  const next = patch.map((cell) => ({ cell, ones: around(cell) }));
  for (let round = 0; round < 110; round += 1) {
    for (const { cell, ones } of next) {
      for (let c = 0; c < 3; c += 1) {
        let sum = 0;
        for (const one of ones) sum += plus[one * 3 + c]!;
        plus[cell * 3 + c]! += 1.75 * (sum / ones.length - plus[cell * 3 + c]!);
      }
    }
  }
  const out = new Float32Array(columns * rows * 4);
  for (const [cell, step] of steps) {
    const t = 1 - step / (SOFT + 1);
    out.set(plus.subarray(cell * 3, cell * 3 + 3), cell * 4);
    out[cell * 4 + 3] = t * t * (3 - 2 * t);
  }
  for (const cell of rim) out.set(plus.subarray(cell * 3, cell * 3 + 3), cell * 4);
  return out;
}

/** What lies between the middles of four cells. x and y are in cells, and each cell has as many values as `out`. */
function between(
  values: Float32Array,
  { columns, rows }: Pick<Grid, 'columns' | 'rows'>,
  x: number,
  y: number,
  out: Float32Array,
): void {
  const u = Math.max(0, Math.min(columns - 1.001, x - 0.5));
  const v = Math.max(0, Math.min(rows - 1.001, y - 0.5));
  const ix = Math.floor(u);
  const iy = Math.floor(v);
  const fx = u - ix;
  const fy = v - iy;
  const count = out.length;
  const at = (iy * columns + ix) * count;
  const row = columns * count;
  for (let c = 0; c < count; c += 1) {
    const top = values[at + c]! * (1 - fx) + values[at + count + c]! * fx;
    const bottom = values[at + row + c]! * (1 - fx) + values[at + row + count + c]! * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
}

/** From a place of the photo to the plate. */
function backwards(m: Matrix): Matrix {
  const [a, b, c, d, e, f, g, h, i] = m;
  const all = [
    e * i - f * h,
    c * h - b * i,
    b * f - c * e,
    f * g - d * i,
    a * i - c * g,
    c * d - a * f,
    d * h - e * g,
    b * g - a * h,
    a * e - b * d,
  ] as const;
  return all.map((value) => value / all[8]) as unknown as Matrix;
}

/** The colour of a photo between its pixels, by the four around it in each direction (Catmull and Rom 1974). */
function readAt({ data, width, height }: Raster, x: number, y: number, out: Float32Array): void {
  const u = Math.max(1, Math.min(width - 3.001, x - 0.5));
  const v = Math.max(1, Math.min(height - 3.001, y - 0.5));
  const ix = Math.floor(u);
  const iy = Math.floor(v);
  let r = 0;
  let g = 0;
  let b = 0;
  for (let j = 0; j < 4; j += 1) {
    const down = nearness(v - iy + 1 - j);
    let at = ((iy + j - 1) * width + ix - 1) * 3;
    for (let i = 0; i < 4; i += 1, at += 3) {
      const weight = down * nearness(u - ix + 1 - i);
      r += data[at]! * weight;
      g += data[at + 1]! * weight;
      b += data[at + 2]! * weight;
    }
  }
  out[0] = r;
  out[1] = g;
  out[2] = b;
}
function nearness(far: number): number {
  const t = Math.abs(far);
  return t < 1 ? 1 + t * t * (1.5 * t - 2.5) : 2 + t * (-4 + t * (2.5 - 0.5 * t));
}

/** The second photo, with the way in which its card lies and how it fits on the first one. */
interface Laid extends Fit {
  way: Corners;
  plate: Raster;
}

/** Looks for the way in which the second card lies. Nearly always it is the first one. */
function layOver(
  plate: Raster,
  grid: Grid,
  spots: readonly Spot[],
  second: Raster,
  corners: Corners,
) {
  const { width, height } = plate;
  const relief = reliefOf(plate);
  const small = halve(second);
  const lit = litCells(grid, spots, 6);
  const [a, b, c, d] = corners;
  let best: Laid | undefined;
  for (const way of [
    [a, b, c, d],
    [c, d, a, b],
    [b, c, d, a],
    [d, a, b, c],
  ] as const) {
    if (!areUsable(way, second, 'card')) continue;
    const size = plateSize(way, second, 'card');
    if (size.width > size.height !== width > height) continue;
    const other = flatten(small, half(way), width, height);
    const otherLit = litCells(grid, findSpots(readGrid(other)), 6);
    const isLit = (x: number, y: number) => {
      const row = Math.min(grid.rows - 1, Math.floor((y * grid.rows) / height));
      const cell =
        row * grid.columns + Math.min(grid.columns - 1, Math.floor((x * grid.columns) / width));
      return lit[cell] === 1 || otherLit[cell] === 1;
    };
    const fit = lineUp(relief, reliefOf(other), isLit);
    if (best === undefined || shareOfSame(fit.squares) > shareOfSame(best.squares)) {
      best = { ...fit, way, plate: other };
    }
    if (shareOfSame(best.squares) >= MOST_SAME) break;
  }
  return best;
}
/** The share of the squares with the same print: below the first it is another card, and above the second it fits. */
const [SOME_SAME, MOST_SAME] = [0.45, 0.6];

/** So exactly is the move of the second plate kept: it changes slowly. */
const COARSE = { columns: 20, rows: 28 };

/**
 * Fills what a light covers on the first photo with what the second one shows there. The corners of both are those of
 * the card. `left`: the places that are still covered.
 */
export function fillSpots(
  first: Raster,
  corners: Corners,
  second: Raster,
  secondCorners: Corners,
): Filled {
  const size = plateSize(corners, first, 'card');
  const [width, height] = [Math.round(size.width * SCALE), Math.round(size.height * SCALE)];
  const plate = flatten(halve(first), half(corners), width, height);
  const grid = readGrid(plate);
  const spots = findSpots(grid);
  if (spots.length === 0) return { photo: first, left: [] };
  const laid = layOver(plate, grid, spots, second, secondCorners);
  if (laid === undefined) return { problem: 'other_card' };
  const agreed = shareOfSame(laid.squares);
  if (laid.squares.length < 8 || agreed < SOME_SAME) return { problem: 'other_card' };
  if (agreed < MOST_SAME) return { problem: 'not_aligned' };

  const moves = new Float32Array(COARSE.columns * COARSE.rows * 2);
  const [wide, high] = [width / COARSE.columns, height / COARSE.rows];
  for (let i = 0; i < COARSE.columns * COARSE.rows; i += 1) {
    const [x, y] = [i % COARSE.columns, Math.floor(i / COARSE.columns)];
    moves.set(laid.move((x + 0.5) * wide, (y + 0.5) * high), i * 2);
  }
  const by = new Float32Array(2);
  const colour = new Float32Array(3);

  // The second plate in the cells of the first one, now with its print at the same place. Nine points tell each colour.
  const cell = width / grid.columns;
  const moved: Raster = {
    data: new Uint8Array(grid.columns * grid.rows * 27),
    width: grid.columns * 3,
    height: grid.rows * 3,
    channels: 3,
  };
  for (let v = 0; v < moved.height; v += 1) {
    for (let u = 0; u < moved.width; u += 1) {
      const [x, y] = [((u + 0.5) * cell) / 3, ((v + 0.5) * cell) / 3];
      between(moves, COARSE, x / wide, y / high, by);
      readAt(laid.plate, x + by[0]!, y + by[1]!, colour);
      const at = (v * moved.width + u) * 3;
      for (let c = 0; c < 3; c += 1) moved.data[at + c] = Math.max(0, Math.min(255, colour[c]!));
    }
  }
  const movedGrid = readGrid(moved);
  const lit = litCells(grid, spots, 6);
  const isOther = litCells(movedGrid, findSpots(movedGrid), 5);
  for (let i = 0; i < isOther.length; i += 1) {
    if (movedGrid.burnt[i]! > 0.3 && lit[i] === 0) isOther[i] = 1;
  }
  const isFull = (i: number) => grid.colour[i]! > 247 || movedGrid.colour[i]! > 247;
  // Every second cell is enough for that.
  const plain = Array.from(lit.keys()).filter(
    (i) => i % 2 === 0 && lit[i] === 0 && isOther[i] === 0,
  );
  const tones = [0, 1, 2].map((k) => {
    const known = plain.map((i) => i * 3 + k).filter((i) => !isFull(i));
    return toneOf(known.map((i) => [grid.colour[i]!, movedGrid.colour[i]!] as const));
  });
  const lighter = grid.colour.map((value, i) =>
    isFull(i) ? NaN : value - movedGrid.colour[i]! * tones[i % 3]!.times - tones[i % 3]!.plus,
  );

  const around = neighbours(grid);
  const halos = spots.map((spot) => ({ spot, cells: haloOf(spot, around, lighter) }));
  const isFree = ({ spot, cells }: (typeof halos)[number]) =>
    !spot.cells.some((one) => isOther[one] === 1) &&
    cells.filter((one) => isOther[one] === 1).length <= 0.08 * cells.length;
  const free = halos.filter(isFree);
  if (free.length === 0) return { problem: 'same_place' };
  // Two cards of one set have the same frame and another player.
  const isStrange = free.some(({ spot }) => {
    const near = laid.squares.filter(
      ({ x, y }) => Math.hypot(x - spot.x * width, y - spot.y * height) < 0.3 * width,
    );
    return near.length >= 4 && shareOfSame(near) < 0.5;
  });
  if (isStrange) return { problem: 'other_card' };
  const left = halos.filter((halo) => !isFree(halo));
  for (const { cells } of left) for (const one of cells) isOther[one] = 1;
  const covered = free.flatMap(({ cells }) => cells);
  const patch = patchFor(grid, covered, lighter, isOther);

  // Into the first photo itself, at its full size.
  const photo: Raster = { ...first, data: new Uint8Array(first.data) };
  const from = rectangleToCorners(width, height, corners);
  const [a, b, c, d, e, f, g, h, i] = backwards(from);
  const to = rectangleToCorners(width, height, laid.way);
  const here = new Float32Array(4);
  for (const { cells } of free) {
    const [x0, y0, x1, y1] = boxOf(cells, grid, cell, from);
    for (let y = Math.max(0, y0); y < Math.min(photo.height, y1); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(photo.width, x1); x += 1) {
        // project() for each pixel, without a new list each time.
        const away = g * (x + 0.5) + h * (y + 0.5) + i;
        const u = (a * (x + 0.5) + b * (y + 0.5) + c) / away;
        const v = (d * (x + 0.5) + e * (y + 0.5) + f) / away;
        if (u < 0 || v < 0 || u > width || v > height) continue;
        between(patch, grid, u / cell, v / cell, here);
        const part = here[3]!;
        if (part <= 0) continue;
        between(moves, COARSE, u / wide, v / high, by);
        const p = u + by[0]!;
        const q = v + by[1]!;
        const far = to[6] * p + to[7] * q + 1;
        const px = (to[0] * p + to[1] * q + to[2]) / far;
        readAt(second, px, (to[3] * p + to[4] * q + to[5]) / far, colour);
        const at = (y * photo.width + x) * 3;
        for (let k = 0; k < 3; k += 1) {
          const value = colour[k]! * tones[k]!.times + tones[k]!.plus + here[k]!;
          // Always from the first photo, because two boxes can lie over each other.
          const mixed = first.data[at + k]! * (1 - part) + value * part;
          photo.data[at + k] = Math.max(0, Math.min(255, Math.round(mixed)));
        }
      }
    }
  }
  return { photo, left: left.map(({ spot }) => spot) };
}

/** The part of the photo that holds these cells and the soft rim around them. */
function boxOf(cells: readonly number[], { columns }: Grid, cell: number, from: Matrix) {
  const xs = cells.map((i) => i % columns);
  const ys = cells.map((i) => Math.floor(i / columns));
  const rim = SOFT + 2;
  const [left, right] = [(Math.min(...xs) - rim) * cell, (Math.max(...xs) + rim) * cell];
  const [top, bottom] = [(Math.min(...ys) - rim) * cell, (Math.max(...ys) + rim) * cell];
  const box = [
    project(from, left, top),
    project(from, right, top),
    project(from, right, bottom),
    project(from, left, bottom),
  ];
  const [across, down] = [box.map(([x]) => x), box.map(([, y]) => y)];
  return [
    Math.floor(Math.min(...across)),
    Math.floor(Math.min(...down)),
    Math.ceil(Math.max(...across)),
    Math.ceil(Math.max(...down)),
  ] as const;
}
