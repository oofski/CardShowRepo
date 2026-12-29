import {
  AIR,
  axisEnd,
  type AxisLines,
  type Room,
  sizeOf,
  widthOf,
} from '../../parts/chart-parts.tsx';

// Where each sale is in the chart, in pixels. Only numbers, so that a test can look at them.

/** Of a dot. */
export const RADIUS = 4;
/** Between a dot and the sides of the drawing, for the ring around the one that somebody looks at. */
const RING = 5;
/** A line through fewer dots would show a way that the price never went. */
const LINE_FROM = 5;
const DAY = 86_400_000;

export interface Sale {
  /** A whole day in UTC, such as 2026-12-29. */
  soldOn: string;
  totalCents: number;
}
export interface Dot {
  x: number;
  y: number;
}
export interface SalesDrawing extends AxisLines {
  /** One for each sale, in the same order. */
  dots: Dot[];
  /** The line through all of them. Empty for a few sales. */
  path: string;
}

/** `sales`: the oldest first. `from` and `to`: the first and the last day of the range, which both have a place. */
export function drawSales(
  sales: readonly Sale[],
  { from, to }: { from: string; to: string },
  room: Room,
  { textOf, unit }: { textOf: (cents: number) => string; unit: number },
): SalesDrawing {
  const { width, height } = room;
  const size = sizeOf(room);
  const end = axisEnd(Math.max(0, ...sales.map(({ totalCents }) => totalCents)), unit);
  const [half, whole] = [textOf(end / 2), textOf(end)];

  const left = Math.max(widthOf(half, size), widthOf(whole, size)) + 8 + AIR;
  const right = Math.max(width, left);
  const base = height - 1.9 * size;
  // The tooltip of the highest dot has its place above it, and a part of that is above the drawing.
  const top = 1.5 * size + RADIUS + RING;
  const yOf = (cents: number) => base - ((base - top) * cents) / end;

  const first = left + RADIUS + RING;
  const last = Math.max(right - RADIUS - RING, first);
  // Both days are midnight in UTC, so no clock that goes back an hour can move one.
  const indexOf = (day: string) => (Date.parse(day) - Date.parse(from)) / DAY;
  const xOf = (day: string) => first + ((last - first) * indexOf(day)) / Math.max(indexOf(to), 1);

  const dots = sales.map(({ soldOn, totalCents }) => ({ x: xOf(soldOn), y: yOf(totalCents) }));
  const n = (value: number) => Math.round(value * 100) / 100;
  return {
    left,
    right,
    base,
    lines: [
      { y: yOf(end / 2), text: half },
      { y: yOf(end), text: whole },
    ],
    dots,
    path: dots.length < LINE_FROM ? '' : `M${dots.map(({ x, y }) => `${n(x)} ${n(y)}`).join('L')}`,
  };
}

/** The dot that somebody means who touches the drawing there: nobody hits one of 8 pixels with a finger. */
export function nearestTo({ x, y }: Dot, dots: readonly Dot[]): number {
  const far = dots.map((dot) => Math.hypot(dot.x - x, dot.y - y));
  return far.indexOf(Math.min(...far));
}
