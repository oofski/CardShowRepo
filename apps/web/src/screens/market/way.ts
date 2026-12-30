import { AIR, type Room, sizeOf, widthOf, widthOfWords } from '../../parts/chart-parts.tsx';
import { type Dot, daysOf, pathOf, type Sale, type SoldDay } from '../browse/sales-chart.ts';

// The way of the price for a seller: one calm line, with its highest, its lowest and its last price in words. Where all of it
// is, in pixels. Only numbers, so that a test can look at them.

/** As high as .market-way in market.css. */
export const WAY_REMS = 15.25;
export const DOT = 5;
/** Of dollars. The axis has the first one with which it needs four lines at the most between the prices. */
const STEPS = [1, 2, 5, 10, 20, 25, 50];
const DAY_MS = 86_400_000;

/** A word in the drawing. `x` is where it begins, or where it ends. */
export interface Word {
  x: number;
  y: number;
  text: string;
  isEnd?: boolean;
}
export interface Way {
  left: number;
  right: number;
  /** The upper and the lower end of what the line can fill. */
  top: number;
  base: number;
  /** The thin lines, each with its price at the left. */
  lines: Word[];
  /** Below the line, the oldest first. */
  dates: Word[];
  days: (SoldDay & Dot)[];
  /** Empty for a few days. Then there is a dot for each sale. */
  path: string;
  dots: Dot[];
  /** What stands at the highest, the lowest and the last sale. */
  words: Word[];
  /** Where these three are, also when a word had no room. */
  marks: Dot[];
}

interface Texts {
  /** $1,250 */
  money: (cents: number) => string;
  /** Dec 21 */
  day: (soldOn: string) => string;
  /** Dec, or Jan 2026 where a year begins */
  month: (soldOn: string) => string;
}

/** The round prices between the two. When there is none, the one price itself. */
export function pricesOnAxis(least: number, most: number): number[] {
  const [low, high] = [least / 100, most / 100];
  let step = 1;
  for (let power = 1; ; power *= 10) {
    const found = STEPS.find((one) => (high - low) / (one * power) <= 4);
    if (found === undefined) continue;
    step = found * power;
    break;
  }
  const [first, last] = [Math.ceil(low / step), Math.floor(high / step)];
  if (first > last) return [most];
  return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step * 100);
}

const later = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** `sales`: the oldest first. `from` and `to`: the first and the last day of the range, which both have a place. */
export function drawWay(
  sales: readonly Sale[],
  { from, to }: { from: string; to: string },
  room: Room,
  texts: Texts,
): Way {
  const { width, height, rem } = room;
  const size = sizeOf(room);
  const prices = sales.map(({ totalCents }) => totalCents);
  const [least, most] = [Math.min(...prices), Math.max(...prices)];
  const axis = pricesOnAxis(least, most);

  const left = Math.max(...axis.map((cents) => widthOf(texts.money(cents), size))) + size;
  const right = Math.max(width, left);
  const top = 2.2 * rem; // for the words above the highest dot
  const base = Math.max(height - 3.4 * rem, top); // for those below the lowest, and the days
  const lowest = Math.min(least, ...axis);
  const span = most - lowest;
  const yOf = (cents: number) =>
    span === 0 ? (top + base) / 2 : top + ((base - top) * (most - cents)) / span;
  const first = left + DOT + AIR;
  const last = Math.max(right - DOT - AIR, first);
  // Both days are midnight in UTC, so no clock that goes back an hour can move one.
  const count = Math.max((Date.parse(to) - Date.parse(from)) / DAY_MS, 1);
  const xOf = (day: string) =>
    first + ((last - first) * (Date.parse(day) - Date.parse(from))) / DAY_MS / count;

  const days = daysOf(sales).map((day) => ({
    ...day,
    x: xOf(day.soldOn),
    y: yOf(day.prices[0] ?? 0),
  }));
  const upper = days.findLast(({ prices: [price] }) => price === most);
  const lower = days.findLast((one) => one.prices.at(-1) === least);
  return {
    left,
    right,
    top,
    base,
    lines: axis.map((cents) => ({ x: 0, y: yOf(cents), text: texts.money(cents) })),
    dates: datesOf({ from, to, count }, { xOf, left, right, y: height - 0.4 * rem, size }, texts),
    days,
    path: pathOf(days),
    dots: sales.map(({ soldOn, totalCents }) => ({ x: xOf(soldOn), y: yOf(totalCents) })),
    words: wordsOf(days, { least, most, yOf, left, right, rem, size }, texts),
    marks: [
      ...(upper ? [{ x: upper.x, y: upper.y }] : []),
      ...(lower ? [{ x: lower.x, y: yOf(least) }] : []), // it need not be on the line
      ...days.slice(-1).map(({ x, y }) => ({ x, y })),
    ],
  };
}

/** The first day, then months, and today. A word that would touch the one before it stays away. */
function datesOf(
  { from, to, count }: { from: string; to: string; count: number },
  {
    xOf,
    left,
    right,
    y,
    size,
  }: { xOf: (day: string) => number; left: number; right: number; y: number; size: number },
  { day, month }: Texts,
): Word[] {
  const today = { x: right, y, text: 'Today', isEnd: true };
  const end = right - widthOfWords(today.text, size) - size;
  const between =
    count < 45
      ? [10, 20].map((days) => ({ at: later(from, days), text: day }))
      : Array.from({ length: count }, (_, index) => later(from, index + 1))
          .filter((one) => one.endsWith('-01') && one < to)
          .filter((one) => count < 120 || (Number(one.slice(5, 7)) - 1) % 3 === 0)
          .map((at) => ({ at, text: month }));
  const words: Word[] = [];
  let free = -Infinity;
  for (const { at, text } of [{ at: from, text: day }, ...between]) {
    const word = { x: Math.max(xOf(at) - DOT, left), y, text: text(at) };
    const stop = word.x + widthOfWords(word.text, size);
    if (word.x < free || stop > end) continue;
    words.push(word);
    free = stop + size;
  }
  return [...words, today];
}

/** Of two words that would lie over each other only the first one stays. */
function wordsOf(
  days: Way['days'],
  {
    least,
    most,
    yOf,
    left,
    right,
    rem,
    size,
  }: {
    least: number;
    most: number;
    yOf: (cents: number) => number;
    left: number;
    right: number;
    rem: number;
    size: number;
  },
  { money, day }: Texts,
): Word[] {
  const last = days.at(-1);
  if (last === undefined) return [];
  const [lastPrice = 0] = last.prices;
  const when = `, ${day(last.soldOn)}`;
  const taken: { from: number; to: number; y: number }[] = [];
  const words: Word[] = [];
  function put(text: string, y: number, place: (wide: number) => number): void {
    const wide = widthOfWords(text, size);
    const x = Math.min(Math.max(place(wide), left), right - wide);
    if (x < 0) return; // very large letters. The number stands above the chart too
    const box = { from: x, to: x + wide, y };
    const isTaken = taken.some(
      (one) => Math.abs(one.y - y) < 1.4 * size && one.from < box.to && box.from < one.to,
    );
    if (isTaken) return;
    taken.push(box);
    words.push({ x, y, text });
  }
  const above = (y: number) => y - 0.9 * rem;
  const below = (y: number) => y + 1.6 * rem;

  // One price needs no superlative.
  if (least === most) {
    put(`${money(most)}${when}`, above(yOf(most)), (wide) => last.x - wide / 2);
    return words;
  }
  const highest = days.findLast(({ prices }) => prices[0] === most) ?? last;
  const lowest = days.findLast(({ prices }) => prices.at(-1) === least) ?? last;
  put(
    `Highest ${money(most)}${lastPrice === most ? when : ''}`,
    above(yOf(most)),
    (wide) => highest.x - wide / 2,
  );
  put(
    `Lowest ${money(least)}${lastPrice === least ? when : ''}`,
    below(yOf(least)),
    () => lowest.x,
  );
  if (lastPrice === most || lastPrice === least) return words;
  const text = `${money(lastPrice)}${when}`;
  const wide = widthOfWords(text, size);
  if (last.x + rem + wide <= right) {
    put(text, last.y + 0.35 * size, () => last.x + rem);
    return words;
  }
  // Above or below the line, wherever that is nearer to its own dot.
  const near = days.filter(({ x }) => x > right - wide - size).map(({ y }) => y);
  const [upper, lower] = [Math.min(...near), Math.max(...near)];
  const isBelow = lower - last.y <= last.y - upper;
  put(text, isBelow ? below(lower) : above(upper), () => right - wide);
  return words;
}

/** The day that somebody means who points there: a line has no dot that a finger could hit. */
export function dayAt(x: number, days: readonly Dot[]): number {
  const far = days.map((day) => Math.abs(day.x - x));
  return far.indexOf(Math.min(...far));
}

/** $82 and $79, or $82, $79 and 3 more */
export function paidText(prices: readonly number[], money: Texts['money']): string {
  const [first = 0, second, ...more] = prices;
  if (second === undefined) return money(first);
  return more.length === 0
    ? `${money(first)} and ${money(second)}`
    : `${money(first)}, ${money(second)} and ${more.length} more`;
}
