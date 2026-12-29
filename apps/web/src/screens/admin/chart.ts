import {
  AIR,
  axisEnd,
  type AxisLines,
  type Room,
  sizeOf,
  widthOf,
} from '../../parts/chart-parts.tsx';

// Where each part of a small bar chart is, in pixels. Only numbers, so that a test can look at them.

/** The widest bar, and what is between two of them. */
const BAR = 24;
const GAP = 2;
const ROUND = 4;

export interface Bar {
  /** Of its whole place, which is what a finger or a mouse hits. */
  slot: { x: number; width: number };
  middle: number;
  /** The upper end of the bar. */
  top: number;
  /** Empty for nothing. */
  path: string;
}

export interface Mark {
  text: string;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
}

export interface Chart extends AxisLines {
  top: number;
  bars: Bar[];
  /** The values of the highest bar and of the last one. */
  marks: Mark[];
}

/** The first of the highest ones. */
export const highestOf = (values: readonly number[]): number => values.indexOf(Math.max(...values));

export function drawChart(
  values: readonly number[],
  room: Room,
  { textOf, unit = 1 }: { textOf: (value: number) => string; unit?: number },
): Chart {
  const { width, height } = room;
  const size = sizeOf(room);
  const highest = highestOf(values);
  const last = values.length - 1;
  const end = axisEnd(values[highest] ?? 0, unit);
  const [half, whole] = [textOf(end / 2), textOf(end)];
  const [highText, lastText] = [textOf(values[highest] ?? 0), textOf(values[last] ?? 0)];

  const left = Math.max(widthOf(half, size), widthOf(whole, size)) + 8 + AIR;
  // With many bars the last value stands beside its bar. Above it, it would lie on a higher one next to it.
  const widest = Math.max(widthOf(highText, size), widthOf(lastText, size)) + GAP;
  const isBeside = last !== highest && (width - left) / values.length < widest;
  const right = isBeside ? width - widthOf(lastText, size) - 6 - AIR : width;
  const top = 1.6 * size;
  const base = height - 1.9 * size;
  const yOf = (value: number) => base - ((base - top) * value) / end;

  const slot = (right - left) / values.length;
  const thick = Math.max(1, Math.min(BAR, slot - GAP));
  const bars = values.map((value, index): Bar => {
    const x = left + index * slot;
    // One of a thousand can still be seen.
    const barTop = value === 0 ? base : Math.min(yOf(value), base - GAP);
    const from = x + (slot - thick) / 2;
    return {
      slot: { x, width: slot },
      middle: x + slot / 2,
      top: barTop,
      path: value === 0 ? '' : barPath(from, barTop, thick, base),
    };
  });

  const marks: Mark[] = [];
  const high = bars[highest];
  if (high !== undefined) {
    const side = widthOf(highText, size) / 2;
    const x = Math.min(Math.max(high.middle, left + side), width - side);
    marks.push({ text: highText, x, y: high.top - 0.4 * size, anchor: 'middle' });
  }
  const today = bars[last];
  if (today !== undefined && last !== highest && !isBeside) {
    const y = today.top - 0.4 * size;
    marks.push({ text: lastText, x: today.middle, y, anchor: 'middle' });
  } else if (today !== undefined && isBeside) {
    // Below the upper end of its bar, so that it never touches the value of a higher one beside it.
    const y = Math.min(today.top + 0.75 * size, base);
    marks.push({ text: lastText, x: right + 6, y, anchor: 'start' });
  }
  return {
    left,
    right,
    top,
    base,
    lines: [
      { y: yOf(end / 2), text: half },
      { y: yOf(end), text: whole },
    ],
    bars,
    marks,
  };
}

/** Round at its upper end and square at the line on which it stands. */
function barPath(x: number, top: number, width: number, base: number): string {
  const r = Math.min(ROUND, width / 2, base - top);
  const n = (value: number) => Math.round(value * 100) / 100;
  return [
    `M${n(x)} ${n(base)}V${n(top + r)}`,
    `Q${n(x)} ${n(top)} ${n(x + r)} ${n(top)}`,
    `H${n(x + width - r)}`,
    `Q${n(x + width)} ${n(top)} ${n(x + width)} ${n(top + r)}`,
    `V${n(base)}Z`,
  ].join('');
}
