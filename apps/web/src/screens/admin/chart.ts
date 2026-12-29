// Where each part of a small bar chart is, in pixels. Only numbers, so that a test can look at them.

/** The widest bar, and what is between two of them. */
const BAR = 24;
const GAP = 2;
const ROUND = 4;

/** The room that the chart has. `rem`: how large the text is, which somebody can have set on their phone. */
export interface Room {
  width: number;
  height: number;
  rem: number;
}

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

export interface Chart {
  /** The lines go from here to there. */
  left: number;
  right: number;
  top: number;
  base: number;
  /** Two lines with their values, the lower one first. */
  lines: { y: number; text: string }[];
  bars: Bar[];
  /** The values of the highest bar and of the last one. */
  marks: Mark[];
}

/**
 * The upper end of the axis: the next round number that has a round half, so that both lines have a clean value. `unit` is
 * the smallest step: 1 for a count, 100 for cents.
 */
export function axisEnd(most: number, unit = 1): number {
  const wanted = Math.max(most / unit, 2);
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step = [1, 2, 4, 6, 8, 10].find((one) => one * power >= wanted) ?? 10;
  // Below 10 only even numbers have a whole half.
  return step * power * unit;
}

/** The first of the highest ones. */
export const highestOf = (values: readonly number[]): number => values.indexOf(Math.max(...values));

/** Room at both ends of the drawing. Until our letters are there, others are used, and they are a little wider. */
export const AIR = 2;

/** About as wide as Inter draws a number. All digits have the same width, and the M of $2M is wider. */
const widthOf = (text: string, size: number) =>
  (0.65 * text.length + 0.28 * (text.split('M').length - 1)) * size;
/** Letters are narrower than digits. */
const widthOfWords = (text: string, size: number) => 0.6 * text.length * size;

export function drawChart(
  values: readonly number[],
  { width, height, rem }: Room,
  { textOf, unit = 1 }: { textOf: (value: number) => string; unit?: number },
): Chart {
  const size = 0.8125 * rem; // --text-s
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

/**
 * What stands below the first bar: the first of these texts that leaves some room before the word at the other end, and
 * nothing when the letters are too large for any of them.
 */
export function startText(
  texts: readonly string[],
  end: string,
  { left, right }: Pick<Chart, 'left' | 'right'>,
  rem: number,
): string | undefined {
  const size = 0.8125 * rem;
  const room = right - left - size - widthOfWords(end, size);
  return texts.find((text) => widthOfWords(text, size) <= room);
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
