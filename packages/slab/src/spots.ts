/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Raster } from './geometry.ts';

/** The straight picture is looked at in cells, so many across. One is 0.6 mm of a card. */
const ACROSS = 100;

/** A lamp or the light of the phone that shines back from the card, and has burnt its place out to plain white. */
export interface Spot {
  /** The cells of the grid that are burnt out. */
  cells: readonly number[];
  /** Its middle, as a share of the width and of the height. */
  x: number;
  y: number;
}

export interface Grid {
  columns: number;
  rows: number;
  /** For each cell the mean of its three colours, 0 to 255. */
  colour: Float32Array;
  /** For each cell the share of its pixels that hold nothing but white. */
  burnt: Float32Array;
  /** From here on a value counted as white for that. */
  from: number;
}

/** Nothing but white. The light of a warm or cool lamp fills only two of the three colours. */
export const BURNT = 250;
/** Up to here print can be as light as a weak lamp. */
export const PALE = 200;
export const isBurnt = (r: number, g: number, b: number, from = BURNT): boolean => {
  const least = Math.min(r, g, b);
  return least >= from - 50 && r + g + b - least - Math.max(r, g, b) >= from;
};

/**
 * The picture in cells. Noise and thin print are gone in them. `from`: from here on it counts as burnt out. A lamp in a
 * darker photo, or a weaker one, is a pale spot of the same form.
 */
export function readGrid({ data, width, height }: Raster, from = BURNT): Grid {
  const columns = ACROSS;
  const rows = Math.max(1, Math.round((ACROSS * height) / width));
  const colour = new Float32Array(columns * rows * 3);
  const burnt = new Float32Array(columns * rows);
  const counts = new Float32Array(columns * rows);
  // Every second pixel of every second row is enough for a mean.
  const step = width >= 800 ? 2 : 1;
  const columnOf = Int32Array.from({ length: width }, (_, x) => Math.floor((x * columns) / width));
  for (let y = 0; y < height; y += step) {
    const row = Math.floor((y * rows) / height) * columns;
    for (let x = 0; x < width; x += step) {
      const cell = row + columnOf[x]!;
      const at = (y * width + x) * 3;
      const r = data[at]!;
      const g = data[at + 1]!;
      const b = data[at + 2]!;
      colour[cell * 3]! += r;
      colour[cell * 3 + 1]! += g;
      colour[cell * 3 + 2]! += b;
      if (isBurnt(r, g, b, from)) burnt[cell]! += 1;
      counts[cell]! += 1;
    }
  }
  for (let cell = 0; cell < counts.length; cell += 1) {
    const count = Math.max(1, counts[cell]!);
    for (let c = 0; c < 3; c += 1) colour[cell * 3 + c]! /= count;
    burnt[cell]! /= count;
  }
  return { columns, rows, colour, burnt, from };
}

/** The cells next to a cell, without the corners. */
export const neighbours =
  ({ columns, rows }: Pick<Grid, 'columns' | 'rows'>) =>
  (cell: number): number[] => {
    const [x, y] = [cell % columns, Math.floor(cell / columns)];
    return [
      ...(x > 0 ? [cell - 1] : []),
      ...(x < columns - 1 ? [cell + 1] : []),
      ...(y > 0 ? [cell - columns] : []),
      ...(y < rows - 1 ? [cell + columns] : []),
    ];
  };

/** As a person sees it, 0 to 255. */
const brightness = ({ colour }: Grid, cell: number): number =>
  0.299 * colour[cell * 3]! + 0.587 * colour[cell * 3 + 1]! + 0.114 * colour[cell * 3 + 2]!;

/** So many cells have to be burnt out before anybody is asked for a second photo. It is a place of 2 x 2 mm. */
const LEAST_CELLS = 8;
/** More than that is no lamp, but a photo that is too bright. */
const MOST_BURNT = 0.2;
/** How far from a spot its glow is looked for, in cells. */
const GLOW = 8;

/** The burnt cells that hang together. */
function groupsOf({ columns, rows, burnt }: Grid): number[][] {
  const seen = new Uint8Array(burnt.length);
  const groups: number[][] = [];
  for (let first = 0; first < burnt.length; first += 1) {
    if (seen[first] === 1 || burnt[first]! < 0.6) continue;
    const group = [first];
    seen[first] = 1;
    for (let next = 0; next < group.length; next += 1) {
      const [x, y] = [group[next]! % columns, Math.floor(group[next]! / columns)];
      for (let v = Math.max(0, y - 1); v <= Math.min(rows - 1, y + 1); v += 1) {
        for (let u = Math.max(0, x - 1); u <= Math.min(columns - 1, x + 1); u += 1) {
          const cell = v * columns + u;
          if (seen[cell] === 1 || burnt[cell]! < 0.6) continue;
          seen[cell] = 1;
          group.push(cell);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** The rectangle around some cells, and the glow around it. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
function boxAround({ columns }: Grid, group: readonly number[]): Box {
  const xs = group.map((cell) => cell % columns);
  const ys = group.map((cell) => Math.floor(cell / columns));
  return {
    left: Math.min(...xs) - GLOW,
    top: Math.min(...ys) - GLOW,
    right: Math.max(...xs) + GLOW,
    bottom: Math.max(...ys) + GLOW,
  };
}
const isIn = ({ left, top, right, bottom }: Box, x: number, y: number) =>
  x >= left && x <= right && y >= top && y <= bottom;

/** Whether the card is as white somewhere else, too. Then the photo is bright, and white alone says nothing. */
function hasWhitePaper(grid: Grid, lamps: readonly Box[]): boolean {
  const { columns, rows } = grid;
  let white = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const isLight = lamps.some((box) => isIn(box, x, y));
      if (!isLight && brightness(grid, y * columns + x) > 243) white += 1;
    }
  }
  return white > 0.03 * columns * rows;
}

/** The white border of a card goes a long way along its edge. */
function isBorder({ columns, rows }: Grid, group: readonly number[]): boolean {
  const onRim = group.filter((cell) => {
    const [x, y] = [cell % columns, Math.floor(cell / columns)];
    return x < 2 || y < 2 || x >= columns - 2 || y >= rows - 2;
  }).length;
  return onRim >= 12 && onRim > 0.35 * group.length;
}

/**
 * White print and white paper end at a line. A light has a glow around it that gets weaker step by step, or it lies in
 * the middle of paper that is less white than it is.
 */
function isLamp(grid: Grid, group: readonly number[], isPaperWhite: boolean): boolean {
  const { columns, rows, burnt, from } = grid;
  const x = mean(group.map((cell) => cell % columns));
  const y = mean(group.map((cell) => Math.floor(cell / columns)));
  const own = new Set(group);
  // A weaker lamp is only as light as its middle. Pale print is so, too, and has to look more like a light.
  const isWeak = from < BURNT && from > PALE;
  const top = isWeak ? mean(group.map((cell) => brightness(grid, cell))) : 255;
  let [counted, glowing] = [0, 0];
  for (let turn = 0; turn < 24; turn += 1) {
    const angle = (turn * Math.PI) / 12;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const cellAt = (far: number) => {
      const [u, v] = [Math.round(x + dx * far), Math.round(y + dy * far)];
      return u < 0 || v < 0 || u >= columns || v >= rows ? undefined : v * columns + u;
    };
    /** Print gets lighter and darker again, and a glow only darker. */
    const isUneven = (from: number) => {
      let up = 0;
      for (let far = from + 1; far < from + GLOW; far += 1) {
        const [here, beyond] = [cellAt(far), cellAt(far + 1)];
        if (here === undefined || beyond === undefined) return true;
        up += Math.max(0, brightness(grid, beyond) - brightness(grid, here));
      }
      return up > 20;
    };
    // Where this ray leaves the spot for good.
    let edge = 0;
    for (let far = 0; far < columns; far += 1) {
      const cell = cellAt(far);
      if (cell === undefined) break;
      if (own.has(cell)) edge = far;
    }
    const near = cellAt(edge + 2);
    const next = cellAt(edge + 3);
    const end = cellAt(edge + GLOW);
    if (near === undefined || next === undefined || end === undefined) continue;
    counted += 1;
    if (burnt[end]! > 0.6) continue;
    const away = brightness(grid, end);
    const drop = top - away;
    const left = (brightness(grid, near) + brightness(grid, next)) / 2 - away;
    if (drop < 45 ? !isPaperWhite : left > 0.18 * drop && !(isPaperWhite && isUneven(edge)))
      glowing += 1;
  }
  return glowing >= (isPaperWhite ? 0.75 : 0.5) * Math.max(isPaperWhite ? 12 : 6, counted);
}

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** Where a light covers the card. The largest first. */
export function findSpots(grid: Grid): Spot[] {
  const { columns, rows } = grid;
  const groups = groupsOf(grid).sort((a, b) => b.length - a.length);
  const all = groups.reduce((sum, group) => sum + group.length, 0);
  if (all > MOST_BURNT * columns * rows) return [];
  const lamps: Box[] = [];
  const spots: Spot[] = [];
  for (const cells of groups) {
    if (cells.length < LEAST_CELLS) break;
    if (isBorder(grid, cells)) continue;
    const box = boxAround(grid, cells);
    if (!isLamp(grid, cells, hasWhitePaper(grid, [...lamps, box]))) continue;
    lamps.push(box);
    spots.push({
      cells,
      x: (mean(cells.map((cell) => cell % columns)) + 0.5) / columns,
      y: (mean(cells.map((cell) => Math.floor(cell / columns))) + 0.5) / rows,
    });
  }
  return spots;
}
