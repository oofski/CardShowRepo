/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import {
  bent,
  type Edge,
  findEdges,
  FINE_FLOOR,
  FLOOR,
  LEAST,
  LEAST_LEFT,
  type Logs,
  logsOf,
  sumsOf,
} from './find-edge.ts';
import type { Around } from './geometry.ts';
import {
  bendAt,
  fitShade,
  hasSeam,
  isShadow,
  leavesTrace,
  refineShade,
  type Shade,
  shapeAt,
  works,
} from './shade.ts';

// A shadow is a place with less light. What is taken back is a smooth map of the light, and never anything about a single
// pixel. So what is on the card stays. A shadow goes as a whole, or nothing is done.

/** How many times as much light each place of the card gets, for red, green and blue. Smooth, and nothing of the card is in it. */
export interface ShadeMap {
  columns: number;
  rows: number;
  values: Float32Array;
}
const MAP = 300;

/** The light that is left at a place of the picture, as a share. In cells of Around, from its middle. */
function leftBy(shade: Shade, x: number, y: number, colour: 1 | 2 | 3): number {
  const nx = Math.cos(shade.turn);
  const ny = Math.sin(shade.turn);
  const along = y * nx - x * ny;
  const away = x * nx + y * ny - bent(shade, along) - bendAt(shade, along);
  return Math.exp(-shade.less[colour] * shapeAt(shade.shapes[colour]!, away));
}
const COLOURS = [1, 2, 3] as const;

function mapOf(shades: readonly Shade[], { across, down }: Around): ShadeMap {
  const [columns, rows] = [MAP, Math.round((MAP * down) / across)];
  const values = new Float32Array(columns * rows * 3).fill(1);
  for (const shade of shades) {
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const u = ((x + 0.5) / columns - 0.5) * across;
        const v = ((y + 0.5) / rows - 0.5) * down;
        for (const colour of COLOURS) {
          values[(y * columns + x) * 3 + colour - 1]! /= leftBy(shade, u, v, colour);
        }
      }
    }
  }
  // Of two edges each one gives light to all that is beyond it. The lightest place keeps the light that it had.
  for (const colour of [0, 1, 2]) {
    let least = Infinity;
    for (let at = colour; at < values.length; at += 3) least = Math.min(least, values[at]!);
    for (let at = colour; at < values.length; at += 3) values[at]! /= least;
  }
  return { columns, rows, values };
}

function takeBack(around: Around, shade: Shade): Around {
  const columns = around.across + 2 * around.margin;
  const rows = around.down + 2 * around.margin;
  const cells = Float32Array.from(around.cells);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const at = (y * columns + x) * 3;
      if (cells[at]! < 0) continue;
      for (const colour of COLOURS) {
        cells[at + colour - 1]! /= leftBy(shade, x + 0.5 - columns / 2, y + 0.5 - rows / 2, colour);
      }
    }
  }
  return { ...around, cells };
}

/** How far the light next to the card is spread: most of it, and nearly all of it, as logarithms. */
function spreadBeside({ cells, across, down, margin }: Around): { most: number; all: number } {
  const columns = across + 2 * margin;
  const lights: number[] = [];
  for (let y = 1; y < down + 2 * margin; y += 2) {
    for (let x = 1; x < columns; x += 2) {
      const near = Math.min(x - margin, y - margin, margin + across - x, margin + down - y);
      const at = (y * columns + x) * 3;
      if (near > -3 || cells[at]! < 0) continue;
      const light = 0.3 * cells[at]! + 0.59 * cells[at + 1]! + 0.11 * cells[at + 2]!;
      lights.push(Math.log(light + FLOOR));
    }
  }
  lights.sort((a, b) => a - b);
  const at = (share: number) => lights[Math.floor(lights.length * share)] ?? 0;
  return { most: at(0.75) - at(0.25), all: at(0.95) - at(0.05) };
}
/** A table does not become less even by the right light, and an even one has no light or dark part left. */
function isEven(before: Around, after: Around): boolean {
  const [was, is] = [spreadBeside(before), spreadBeside(after)];
  if (is.all > was.all + 0.1) return false;
  if (was.most < 1 && is.most > was.most + 0.05) return false;
  return is.most > 0.3 || is.all < 0.7;
}

/**
 * Whether a place would be lighter now than anything on the card that has kept its light, so that it was never in a
 * shadow. An arm has a second edge, and it can cross only a corner of the card.
 */
function isTooLight({ cells, across, down, margin }: Around, map: ShadeMap): boolean {
  const columns = across + 2 * margin;
  const lit: number[] = [];
  const given: number[] = [];
  for (let y = 4; y < down - 4; y += 1) {
    const row = Math.floor(((y + 0.5) * map.rows) / down) * map.columns;
    for (let x = 4; x < across - 4; x += 1) {
      const at = ((y + margin) * columns + x + margin) * 3;
      const from = (row + Math.floor(((x + 0.5) * map.columns) / across)) * 3;
      const [r, g, b] = [map.values[from]!, map.values[from + 1]!, map.values[from + 2]!];
      const most = Math.max(cells[at]! * r, cells[at + 1]! * g, cells[at + 2]! * b);
      (Math.max(r, g, b) < 1.1 ? lit : given).push(most);
    }
  }
  lit.sort((a, b) => a - b);
  const lightest = Math.min(1.12, 1.2 * (lit[Math.floor(lit.length * 0.99)] ?? 0));
  // So many cells are 2 mm wide and high.
  return given.filter((light) => light > lightest).length > 60;
}

export type Shadow =
  | { state: 'none' }
  /** It is there, and stays as it is. */
  | { state: 'left' }
  /** Taken back with this map. */
  | { state: 'lightened'; map: ShadeMap };

/** With fewer places than that on the card an edge is a short one: 2.5 cm. */
const SHORT = 50;
/** An arm has two edges, and there can be more than one lamp. */
const MOST_EDGES = 3;

/** The shade that takes this edge back without a trace, if there is one. */
function takenBack(logs: Logs, edge: Edge): Shade | undefined {
  const { shade, strip } = fitShade(logs, edge);
  if (!works(strip, shade)) return undefined;
  const fine = refineShade(logs, shade);
  return works(fine.strip, fine.shade) && !hasSeam(fine.strip, fine.shade) ? fine.shade : undefined;
}

/** Looks for shadows, and for the light that takes them back. All of them, or none: half of it would look worse. */
export function readShadow(around: Around): Shadow {
  const shades: Shade[] = [];
  let now = around;
  for (;;) {
    const least = shades.length === 0 ? LEAST : LEAST_LEFT;
    const sums = sumsOf(now);
    let logs: Logs | undefined;
    const edges: Edge[] = [];
    for (const found of findEdges(sums, least)) {
      // A short one crosses only a corner. It is seen too little to be taken back, and next to a longer one it is a
      // second edge of the same shadow.
      if (shades.length > 0 && found.some(({ onCard }) => onCard < SHORT)) return { state: 'left' };
      for (const edge of found) {
        logs ??= logsOf(sums, 1, 0, FINE_FLOOR);
        if (edges.length === 3) break;
        if (edge.onCard >= SHORT && isShadow(logs, edge, least)) edges.push(edge);
      }
      if (edges.length > 0) break;
    }
    if (logs === undefined || edges.length === 0) break;
    if (shades.length === MOST_EDGES) return { state: 'left' };
    // The surest one can lie across the real one. Then the next one can be right.
    let shade: Shade | undefined;
    for (const edge of edges) shade ??= takenBack(logs, edge);
    // A weaker one that stays is still a shadow on the card. Then nothing is done.
    if (shade === undefined) return { state: 'left' };
    shades.push(shade);
    now = takeBack(now, shade);
  }
  if (shades.length === 0) return { state: 'none' };
  const after = logsOf(sumsOf(now), 1, 0, FINE_FLOOR);
  if (shades.some((shade) => leavesTrace(after, shade))) return { state: 'left' };
  const map = mapOf(shades, around);
  return !isEven(around, now) || isTooLight(around, map)
    ? { state: 'left' }
    : { state: 'lightened', map };
}

/** How many times as much light a place of the card gets, for one colour. x and y are 0 to 1. */
export function shadeAt({ columns, rows, values }: ShadeMap, x: number, y: number, colour: number) {
  const u = Math.max(0, Math.min(columns - 1.001, x * columns - 0.5));
  const v = Math.max(0, Math.min(rows - 1.001, y * rows - 0.5));
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const [s, t] = [u - i, v - j];
  const at = (j * columns + i) * 3 + colour;
  const below = at + columns * 3;
  return (
    (values[at]! * (1 - s) + values[at + 3]! * s) * (1 - t) +
    (values[below]! * (1 - s) + values[below + 3]! * s) * t
  );
}
