import { describe, expect, it } from 'vitest';

import { widthOfWords } from '../src/parts/chart-parts.tsx';
import type { Sale } from '../src/screens/browse/sales-chart.ts';
import { dayAt, DOT, drawWay, paidText, pricesOnAxis } from '../src/screens/market/way.ts';
import { money } from '../src/text/money.ts';

const QUARTER = { from: '2026-10-01', to: '2026-12-29' };
const MONTH = { from: '2026-11-30', to: '2026-12-29' };
const YEAR = { from: '2025-12-30', to: '2026-12-29' };
const DAY = 86_400_000;
const dayOf = (index: number, { from } = QUARTER) =>
  new Date(Date.parse(from) + index * DAY).toISOString().slice(0, 10);
const TEXTS = {
  money,
  day: (day: string) => day.slice(5),
  month: (day: string) => day.slice(5, 7),
};

/** [day, dollars] */
const sold = (...sales: [number, number][]): Sale[] =>
  sales.map(([day, dollars]) => ({ soldOn: dayOf(day), totalCents: dollars * 100 }));
const WAY = sold(
  [0, 62],
  [8, 58],
  [8, 60],
  [20, 74],
  [40, 88],
  [52, 96],
  [52, 90],
  [70, 74],
  [81, 82],
);

/** A phone, a small phone, both with letters twice as large, and a computer. */
const ROOMS = [
  { width: 350, height: 244, rem: 16 },
  { width: 288, height: 244, rem: 16 },
  { width: 350, height: 488, rem: 32 },
  { width: 288, height: 488, rem: 32 },
  { width: 728, height: 244, rem: 16 },
];
const [phone = { width: 0, height: 0, rem: 0 }] = ROOMS;
const draw = (sales: readonly Sale[], days = QUARTER, room = phone) =>
  drawWay(sales, days, room, TEXTS);

describe('the way of the price', () => {
  it.each([
    ['some sales', WAY],
    ['one sale', sold([30, 82])],
    ['two prices', sold([3, 82], [88, 83])],
    ['the first and the last day', sold([0, 10], [89, 36_500])],
    ['a price of nothing', sold([0, 0], [89, 0])],
    ['cents', [{ soldOn: dayOf(4), totalCents: 8_250 }]],
    ['millions', sold([0, 1_250_000], [10, 2_000_000], [89, 9_999_999])],
  ])('stays in its room: %s', (_, sales) => {
    for (const room of ROOMS) {
      const { days, dots, left, right, lines, dates, words, top, base } = draw(
        sales,
        QUARTER,
        room,
      );
      expect(dots).toHaveLength(sales.length);
      for (const { x, y } of [...days, ...dots]) {
        expect(x - DOT).toBeGreaterThanOrEqual(left);
        expect(x + DOT).toBeLessThanOrEqual(Math.max(right, left + 2 * DOT + 4));
        expect(y).toBeGreaterThanOrEqual(top - 0.01);
        expect(y).toBeLessThanOrEqual(base + 0.01);
      }
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length).toBeLessThanOrEqual(5);
      for (const word of [...dates, ...words]) {
        const wide = widthOfWords(word.text, 0.875 * room.rem);
        expect(word.x).toBeGreaterThanOrEqual(0);
        expect(word.isEnd ? word.x : word.x + wide).toBeLessThanOrEqual(room.width + 0.01);
        expect(word.y).toBeLessThanOrEqual(room.height);
        expect(word.y).toBeGreaterThan(0);
      }
    }
  });

  it('goes through the highest sale of each day, and only from five days on', () => {
    const { path, days } = draw(WAY);
    expect(path.split('L')).toHaveLength(7);
    expect(days.map(({ prices }) => prices[0])).toEqual(
      [62, 60, 74, 88, 96, 74, 82].map((dollars) => dollars * 100),
    );
    expect(draw(sold([0, 1], [1, 2], [1, 3], [2, 4], [3, 5])).path).toBe('');
  });

  it('says the highest, the lowest and the last price, and which day that was', () => {
    const texts = (sales: Sale[], room = ROOMS[4]) =>
      draw(sales, QUARTER, room).words.map(({ text }) => text);
    expect(texts(WAY)).toEqual(['Highest $96', 'Lowest $58', '$82, 12-21']);
    // The last one is one of the two, and is not said twice.
    expect(texts(sold([0, 62], [40, 58], [81, 96]))).toEqual(['Highest $96, 12-21', 'Lowest $58']);
    expect(texts(sold([0, 62], [40, 96], [81, 58]))).toEqual(['Highest $96', 'Lowest $58, 12-21']);
    expect(texts(sold([0, 62], [81, 62]))).toEqual(['$62, 12-21']);
  });

  it('never writes one word over another', () => {
    for (const room of ROOMS) {
      for (const last of [50, 60, 75, 89]) {
        const { words } = draw(sold([0, 60], [last - 1, 96], [last, 95]), QUARTER, room);
        const size = 0.875 * room.rem;
        for (const [index, one] of words.entries()) {
          for (const other of words.slice(index + 1)) {
            const isApart =
              Math.abs(one.y - other.y) >= 1.4 * size ||
              one.x + widthOfWords(one.text, size) <= other.x ||
              other.x + widthOfWords(other.text, size) <= one.x;
            expect(isApart, `${one.text} and ${other.text}`).toBe(true);
          }
        }
      }
    }
  });

  it('has months, or days for 30 days, and ends with today', () => {
    const wide = { width: 728, height: 244, rem: 16 };
    const dates = (range: typeof QUARTER) =>
      drawWay([{ soldOn: range.to, totalCents: 100 }], range, wide, TEXTS).dates.map(
        ({ text }) => text,
      );
    expect(dates(QUARTER)).toEqual(['10-01', '11', '12', 'Today']);
    expect(dates(MONTH)).toEqual(['11-30', '12-10', '12-20', 'Today']);
    // January would touch the first day.
    expect(dates(YEAR)).toEqual(['12-30', '04', '07', '10', 'Today']);
  });
});

describe('the prices at the side', () => {
  it('are round, at most five, and lie between the lowest and the highest', () => {
    expect(pricesOnAxis(5_800, 9_600)).toEqual([6_000, 7_000, 8_000, 9_000]);
    expect(pricesOnAxis(3_325_000, 3_800_000)).toEqual([3_400_000, 3_600_000, 3_800_000]);
    expect(pricesOnAxis(8_200, 8_200)).toEqual([8_200]);
    expect(pricesOnAxis(8_250, 8_260)).toEqual([8_260]);
    for (const most of [1, 99, 12_345, 5_000_000, 1_000_000_000]) {
      const lines = pricesOnAxis(0, most);
      expect(lines.length).toBeLessThanOrEqual(5);
      expect(Math.max(...lines)).toBeLessThanOrEqual(most);
    }
  });
});

describe('what somebody points at', () => {
  it('is the nearest day, whatever its price is', () => {
    const days = [10, 50, 90].map((x) => ({ x, y: 0 }));
    expect([0, 29, 31, 400].map((x) => dayAt(x, days))).toEqual([0, 0, 1, 2]);
  });
  it('says all that was paid on that day', () => {
    expect(paidText([8_200], money)).toBe('$82');
    expect(paidText([8_200, 7_900], money)).toBe('$82 and $79');
    expect(paidText([8_200, 7_900, 7_000, 6_000], money)).toBe('$82, $79 and 2 more');
  });
});
