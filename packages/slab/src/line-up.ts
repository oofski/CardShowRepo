/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Raster } from './geometry.ts';

// Lines the straight pictures of two photos up by the print of the card. Their corners are off by some pixels, and a
// card in a sleeve is never quite flat.

/** A grey picture in which the light plays no role: only how a place differs from what is around it. */
interface Relief {
  width: number;
  height: number;
  data: Float32Array;
}

/** The mean of the square around each place. */
function means(values: Float32Array, width: number, height: number, reach: number): Float32Array {
  const line = width + 1;
  const sums = new Float64Array(line * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    let to = (y + 1) * line + 1;
    for (let at = y * width; at < (y + 1) * width; at += 1, to += 1) {
      row += values[at]!;
      sums[to] = sums[to - line]! + row;
    }
  }
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - reach) * line;
    const bottom = Math.min(height, y + reach + 1) * line;
    const high = (bottom - top) / line;
    for (let x = 0; x < width; x += 1) {
      const left = x > reach ? x - reach : 0;
      const right = x + reach + 1 < width ? x + reach + 1 : width;
      const sum =
        sums[bottom + right]! - sums[top + right]! - sums[bottom + left]! + sums[top + left]!;
      out[y * width + x] = sum / (high * (right - left));
    }
  }
  return out;
}

export function reliefOf({ data, width, height }: Raster): Relief {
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

export type Move = (x: number, y: number) => readonly [dx: number, dy: number];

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

export interface Fit {
  move: Move;
  /** The squares with print, and whether the second photo has the same print there. */
  squares: { x: number; y: number; isSame: boolean }[];
}
/** The share of them, of those that lie near a place or of all. */
export const shareOfSame = (squares: Fit['squares']): number =>
  squares.filter(({ isSame }) => isSame).length / Math.max(1, squares.length);
/** Lines the second plate up with the first one. */
export function lineUp(a: Relief, b: Relief, isLit: (x: number, y: number) => boolean): Fit {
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
  /** In a pattern that comes again and again a square also fits one step further. Then it has to fit here, too. */
  const isHere = ({ x, y }: Block): boolean => {
    const [dx, dy] = move(x, y);
    const place = { x: x - BLOCK / 2, y: y - BLOCK / 2, size: BLOCK };
    const block = findBlock(a, b, place, [Math.round(dx), Math.round(dy)], 1);
    return block !== undefined && block.alike > 0.75;
  };
  const known = blocks.map((block) => ({
    x: block.x,
    y: block.y,
    isSame: good.has(block) || isHere(block),
  }));
  return { move, squares: [...strange, ...known] };
}
