/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';

import { hardnessOf, hasOtherColours, type Pair, sharpnessOf, toneOf } from './agree.ts';
import { areUsable } from './find-slab.ts';
import { type Matrix, project, type Raster, rectangleToCorners } from './geometry.ts';
import { BURNT, type Grid, findSpots, neighbours, readGrid, type Spot } from './spots.ts';
import { type Fit, lineUp, reliefOf, shareOfSame } from './line-up.ts';
import { plateSize } from './shape.ts';

// A light covers a part of a card, and a second photo of the same side shows what lies under it. Both are lined up by
// the print of the card, and only the covered places are filled. Every pixel comes from one of the two photos.

/** Why nothing was filled. */
export type FillProblem =
  /** It is another card or its other side, or too little of it is seen. */
  | 'other_card'
  /** The print is the same, and its colours are not. It can be another version of the card. */
  | 'other_colours'
  /** It is the same card, but bent, so that the print would not meet. */
  | 'not_aligned'
  /** Its print is much softer than that of the first one. */
  | 'blurred'
  /** The second photo has light on the same place, or something else is over it. */
  | 'same_place';
export type Filled =
  | {
      photo: Raster;
      /** Where light is left on the photo, also where it is only weaker now. */
      left: readonly Spot[];
    }
  | { problem: FillProblem };

/** The plates are compared at this share of their size. */
const SCALE = 0.5;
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

type Around = ReturnType<typeof neighbours>;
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
/** By how much the second plate is moved at a place of the first one. */
type Shift = (x: number, y: number, out: Float32Array) => void;
function shiftOf({ move }: Laid, { width, height }: Raster): Shift {
  const moves = new Float32Array(COARSE.columns * COARSE.rows * 2);
  const [wide, high] = [width / COARSE.columns, height / COARSE.rows];
  for (let i = 0; i < COARSE.columns * COARSE.rows; i += 1) {
    const [x, y] = [i % COARSE.columns, Math.floor(i / COARSE.columns)];
    moves.set(move((x + 0.5) * wide, (y + 0.5) * high), i * 2);
  }
  return (x, y, out) => between(moves, COARSE, x / wide, y / high, out);
}

/** The second plate in the cells of the first one, with its print at the same place. Nine points tell each colour. */
function inCells({ plate }: Laid, { columns, rows }: Grid, cell: number, shift: Shift): Raster {
  const [width, height] = [columns * 3, rows * 3];
  const data = new Uint8Array(width * height * 3);
  const by = new Float32Array(2);
  const colour = new Float32Array(3);
  for (let v = 0; v < height; v += 1) {
    for (let u = 0; u < width; u += 1) {
      const [x, y] = [((u + 0.5) * cell) / 3, ((v + 0.5) * cell) / 3];
      shift(x, y, by);
      readAt(plate, x + by[0]!, y + by[1]!, colour);
      const at = (v * width + u) * 3;
      for (let c = 0; c < 3; c += 1) data[at + c] = Math.max(0, Math.min(255, colour[c]!));
    }
  }
  return { data, width, height, channels: 3 };
}

/** The squares with print in which the sharpness is compared: so many, those next to the light, and so wide. */
const [SQUARES, SIDE] = [24, 48];
function squaresNear(spots: readonly Spot[], plate: Raster, laid: Laid, shift: Shift): Pair[] {
  const { width, height, data } = plate;
  const awayFrom = (x: number, y: number) =>
    Math.min(...spots.map((spot) => Math.hypot(x - spot.x * width, y - spot.y * height)));
  const grey = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  const by = new Float32Array(2);
  const colour = new Float32Array(3);
  return laid.squares
    .filter(({ isSame }) => isSame)
    .map(({ x, y }) => ({ x, y, away: awayFrom(x, y) }))
    .sort((one, other) => one.away - other.away)
    .slice(0, SQUARES)
    .map(({ x, y }): Pair => {
      const [first, second] = [new Float32Array(SIDE * SIDE), new Float32Array(SIDE * SIDE)];
      const [left, top] = [Math.round(x - SIDE / 2), Math.round(y - SIDE / 2)];
      for (let i = 0; i < first.length; i += 1) {
        const [u, v] = [left + (i % SIDE), top + Math.floor(i / SIDE)];
        const at = (v * width + u) * 3;
        first[i] = grey(data[at]!, data[at + 1]!, data[at + 2]!);
        shift(u + 0.5, v + 0.5, by);
        readAt(laid.plate, u + 0.5 + by[0]!, v + 0.5 + by[1]!, colour);
        second[i] = grey(colour[0]!, colour[1]!, colour[2]!);
      }
      return [first, second];
    });
}
/** Less of the fine print of the first photo, and the filled place would be a soft patch on a sharp card. */
const SHARP = 0.4;
/** The same for the whole plate, when the print of a very blurred photo cannot be found any more. */
const HARD = 0.65;

/**
 * A lamp is a pale spot with a glow, also when it burns nothing out. As light as the first ones it is as bad as the one
 * on the first photo. As light as the others it lets some print through, and that is better than nothing.
 */
const LAMPS = [BURNT, 225, 205];
const SHEEN = [175, 160];
/** So many cells can differ by chance, or because the rainbow of a foil ends at a line. */
const FEW = 0.04;
/** Three values for each cell, such as by how much the first photo is lighter there than the second one. */
type Colours = (cell: number) => number[];
/** Where that changes at once from one cell to the next. Light changes slowly, and another print does not. */
const stepsAt = (cell: number, around: Around, colours: Colours): number[] => {
  const ones = around(cell).map(colours);
  // Where a colour of a cell is not known NaN comes out, which is larger than nothing.
  return colours(cell).map(
    (value, c) => value - ones.reduce((sum, one) => sum + one[c]!, 0) / ones.length,
  );
};
/**
 * Whether another picture is on the second photo, though all the print that could be compared is the same. In uneven light
 * the lines of the print are weaker or stronger, and still the same ones.
 */
function hasOtherPicture(
  cells: readonly number[],
  around: Around,
  first: Colours,
  differs: Colours,
): boolean {
  const stepAt = (cell: number, colours: Colours) => {
    const [r, g, b] = stepsAt(cell, around, colours);
    return Math.abs(r! + g! + b!) / 3;
  };
  const count = cells.filter((cell) => {
    const step = stepAt(cell, differs);
    return step > 8 && step > 0.6 * stepAt(cell, first);
  }).length;
  return count > FEW * cells.length;
}
/** Whether the second photo shows something else around a light, such as a finger, or a pale sheen that is larger. */
function isHidden(near: readonly number[], around: Around, differs: Colours): boolean {
  const count = near.filter(
    (cell) =>
      // The first photo is lighter there than the second one, by less and less from cell to cell.
      Math.max(...differs(cell)) < -20 ||
      stepsAt(cell, around, differs).some((step) => Math.abs(step) > 12),
  ).length;
  return count > FEW * near.length;
}

/**
 * Fills what a light covers on the first photo with what the second one shows there. The corners of both are those of
 * the card.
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
  const isLittle = laid.squares.length < 8;
  if (isLittle || agreed < MOST_SAME) {
    if (hardnessOf(laid.plate) < HARD * hardnessOf(plate)) return { problem: 'blurred' };
    return { problem: isLittle || agreed < SOME_SAME ? 'other_card' : 'not_aligned' };
  }
  const shift = shiftOf(laid, plate);
  if (sharpnessOf(squaresNear(spots, plate, laid, shift), SIDE) < SHARP) {
    return { problem: 'blurred' };
  }
  // Two cards of one set have the same frame and another player.
  const isStrange = spots.some((spot) => {
    const near = laid.squares.filter(
      ({ x, y }) => Math.hypot(x - spot.x * width, y - spot.y * height) < 0.3 * width,
    );
    return near.length >= 4 && shareOfSame(near) < 0.5;
  });
  if (isStrange) return { problem: 'other_card' };

  const cell = width / grid.columns;
  const moved = inCells(laid, grid, cell, shift);
  const movedGrid = readGrid(moved);
  const lit = litCells(grid, spots, 6);
  const lamps = LAMPS.flatMap((from) => findSpots(readGrid(moved, from)));
  const isOther = litCells(movedGrid, lamps, 5);
  for (let i = 0; i < isOther.length; i += 1) {
    if (movedGrid.burnt[i]! > 0.3 && lit[i] === 0) isOther[i] = 1;
  }
  const isFull = (i: number) => grid.colour[i]! > 247 || movedGrid.colour[i]! > 247;
  const plain = Array.from(lit.keys()).filter((i) => lit[i] === 0 && isOther[i] === 0);
  const tones = [0, 1, 2].map((k) => {
    // Every second cell is enough for that.
    const known = plain.map((i) => i * 3 + k).filter((i) => i % 2 === 0 && !isFull(i));
    return toneOf(known.map((i) => [grid.colour[i]!, movedGrid.colour[i]!] as const));
  });
  const toned = (i: number) => movedGrid.colour[i]! * tones[i % 3]!.times + tones[i % 3]!.plus;
  const lighter = grid.colour.map((value, i) => (isFull(i) ? NaN : value - toned(i)));
  const isKnown = (i: number) => !isFull(i * 3) && !isFull(i * 3 + 1) && !isFull(i * 3 + 2);
  const coloursOf = (i: number, k: number) => [grid.colour[i * 3 + k]!, toned(i * 3 + k)] as const;
  const known = plain.filter(isKnown);
  if (hasOtherColours(grid, coloursOf, known)) return { problem: 'other_colours' };
  const around = neighbours(grid);
  const own: Colours = (i) => [...grid.colour.subarray(i * 3, i * 3 + 3)];
  const differs: Colours = (i) => [...lighter.subarray(i * 3, i * 3 + 3)];
  if (hasOtherPicture(known, around, own, differs)) return { problem: 'other_card' };

  const halos = spots.map((spot) => ({ spot, cells: haloOf(spot, around, lighter) }));
  const free = halos.filter(({ spot, cells }) => {
    if (spot.cells.some((one) => isOther[one] === 1)) return false;
    if (cells.filter((one) => isOther[one] === 1).length > 0.08 * cells.length) return false;
    const near = [...grow(spot.cells, around, 9, () => true)].flatMap(([i, step]) =>
      step >= 2 && isKnown(i) && isOther[i] === 0 ? [i] : [],
    );
    return !isHidden(near, around, differs);
  });
  if (free.length === 0) return { problem: 'same_place' };
  const left = halos.filter((halo) => !free.includes(halo));
  for (const { cells } of left) for (const one of cells) isOther[one] = 1;
  const sheen = new Set(
    SHEEN.flatMap((from) => findSpots(readGrid(moved, from)).flatMap(({ cells }) => cells)),
  );
  const pale = free.filter(({ spot }) => spot.cells.some((one) => sheen.has(one)));
  const covered = free.flatMap(({ cells }) => cells);
  const patch = patchFor(grid, covered, lighter, isOther);

  // Into the first photo itself, at its full size.
  const photo: Raster = { ...first, data: new Uint8Array(first.data) };
  const from = rectangleToCorners(width, height, corners);
  const [a, b, c, d, e, f, g, h, i] = backwards(from);
  const to = rectangleToCorners(width, height, laid.way);
  const here = new Float32Array(4);
  const by = new Float32Array(2);
  const colour = new Float32Array(3);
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
        shift(u, v, by);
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
  return { photo, left: [...left, ...pale].map(({ spot }) => spot) };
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
