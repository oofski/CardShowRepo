import { describe, expect, it } from 'vitest';

import { axisEnd, startText } from '../src/parts/chart-parts.tsx';
import { drawChart, highestOf } from '../src/screens/admin/chart.ts';
import {
  changeText,
  dollarText,
  megabytes,
  shortDollars,
  shortText,
  spanText,
} from '../src/screens/admin/numbers.ts';

const room = { width: 326, height: 176, rem: 16 };
const draw = (values: number[], more = {}) =>
  drawChart(values, { ...room, ...more }, { textOf: shortText });
const month = Array.from({ length: 30 }, (_, index) => (index * 7) % 13);

describe('a chart', () => {
  it.each([
    [0, 2],
    [1, 2],
    [2, 2],
    [3, 4],
    [5, 6],
    [9, 10],
    [11, 20],
    [35, 40],
    [100, 100],
    [101, 200],
    [4_100, 6_000],
  ])('with %i as its highest value ends at %i, whose half is a whole number too', (most, end) => {
    expect(axisEnd(most)).toBe(end);
    expect(Number.isInteger(end / 2)).toBe(true);
    expect(axisEnd(most * 100, 100)).toBe(end * 100); // whole dollars
  });

  it('has a place for each value, one beside the other and as wide as the room', () => {
    for (const width of [224, 326, 500]) {
      const { bars, left, right } = draw(month, { width });
      expect(bars).toHaveLength(30);
      expect(bars[0]?.slot.x).toBeCloseTo(left);
      const last = bars.at(-1)?.slot;
      expect((last?.x ?? 0) + (last?.width ?? 0)).toBeCloseTo(right);
      expect(right).toBeLessThanOrEqual(width);
    }
  });

  /** Left, right and upper end of a bar, as it is drawn. */
  const sidesOf = (path: string) => {
    const numbers = path.match(/-?[\d.]+/g)?.map(Number) ?? [];
    return { x: numbers[0] ?? 0, to: numbers[8] ?? 0, top: numbers[4] ?? 0 };
  };

  it('has bars of 24 pixels at most, with 2 pixels or more between them', () => {
    for (const values of [month, month.slice(0, 7), month.slice(0, 13)]) {
      const sides = draw(values.map((value) => value + 1)).bars.map(({ path }) => sidesOf(path));
      for (const [index, { x, to }] of sides.entries()) {
        expect(to - x).toBeGreaterThan(0);
        expect(to - x).toBeLessThanOrEqual(24.01);
        const next = sides[index + 1]?.x ?? Infinity;
        expect(next - to).toBeGreaterThanOrEqual(1.98);
      }
    }
  });

  it('draws nothing for a zero, and the least value can still be seen', () => {
    const { bars, base } = draw([0, 1, 10_000]);
    expect(bars[0]?.path).toBe('');
    expect(base - (bars[1]?.top ?? base)).toBe(2);
    expect(sidesOf(bars[2]?.path ?? '').top).toBeCloseTo(bars[2]?.top ?? 0, 1);
  });

  it('is as high as the value says, below its upper line', () => {
    const { bars, base, top } = draw([5, 10, 0]);
    const heights = bars.map((bar) => base - bar.top);
    expect(heights[1]).toBeCloseTo(base - top);
    expect(heights[0]).toBeCloseTo((base - top) / 2);
    const lines = draw([5, 10, 0]).lines;
    expect(lines.map(({ text }) => text)).toEqual(['5', '10']);
    expect(lines[0]?.y).toBeCloseTo((base + top) / 2);
    expect(lines[1]?.y).toBeCloseTo(top);
  });

  it('has more room beside its lines for longer words, and for the wide M', () => {
    const left = (...values: number[]) =>
      drawChart(values, room, { textOf: shortDollars, unit: 100 }).left;
    expect(left(60_000)).toBeCloseTo(4 * 0.65 * 13 + 10); // $600
    expect(left(120_000_000)).toBeGreaterThanOrEqual((2 * 0.65 + 0.92) * 13 + 10); // $2M
  });

  it('says the values of the highest and of the last bar, and one of them when they are the same', () => {
    expect(draw([1, 9, 9, 4]).marks.map(({ text }) => text)).toEqual(['9', '4']);
    expect(highestOf([1, 9, 9, 4])).toBe(1);
    expect(draw([1, 4, 9]).marks.map(({ text }) => text)).toEqual(['9']);
    expect(draw([3, 0, 0]).marks.map(({ text }) => text)).toEqual(['3', '0']);
  });

  it('has the last value above its bar when that is wide enough, and beside it otherwise', () => {
    const [week, days] = [draw([5, 9, 3, 4, 6, 2, 7]), draw(month)];
    expect(week.marks.at(-1)).toMatchObject({ anchor: 'middle', x: week.bars.at(-1)?.middle });
    expect(week.right).toBe(room.width);
    expect(days.marks.at(-1)?.anchor).toBe('start');
    expect(days.marks.at(-1)?.x).toBeGreaterThan(days.right);
  });

  it('keeps the words in the room and apart from each other, also with large letters', () => {
    for (const rem of [16, 32]) {
      const [size, letter] = [0.8125 * rem, 0.8125 * rem * 0.65];
      for (const values of [
        [12_000, 0, 0, 0],
        [0, 0, 12_000, 11_900],
        [0, 0, 12_000, 0],
        [0, 0, 0, 12_000],
        [0, 0, 0, 0, 0, 12_000, 8],
        [0, 0, 0, 0, 0, 9, 8_000],
        month,
      ]) {
        const { marks, top, base } = draw(values, { rem, height: 11 * rem });
        const boxes = marks.map(({ text, x, y, anchor }) => {
          const width = text.length * letter;
          const from = anchor === 'start' ? x : x - width / 2;
          return { from, to: from + width, high: y - 0.73 * size, low: y };
        });
        for (const { from, to, high, low } of boxes) {
          expect(from).toBeGreaterThanOrEqual(0);
          expect(to).toBeLessThanOrEqual(room.width + 0.01);
          expect(high).toBeGreaterThanOrEqual(0);
          expect(low).toBeLessThanOrEqual(base);
        }
        const [a, b] = boxes;
        const isApart =
          !a || !b || a.to <= b.from || b.to <= a.from || a.low < b.high || b.low < a.high;
        expect(isApart).toBe(true);
        expect(base).toBeGreaterThan(top);
      }
    }
  });
});

describe('the day below the first bar', () => {
  const texts = ['Thu, Oct 1', 'Oct 1'];
  const start = (width: number, rem: number) =>
    startText(texts, 'Today', { left: 60, right: 60 + width }, rem);

  it('is as long as the room allows, and not there when no text fits', () => {
    expect(start(260, 16)).toBe('Thu, Oct 1');
    expect(start(260, 24)).toBe('Thu, Oct 1');
    expect(start(240, 32)).toBe('Oct 1');
    expect(start(180, 32)).toBeUndefined();
  });
});

describe('the words around the numbers', () => {
  it.each([
    [12, 0, '12 more than the 30 days before'],
    [42, 30, '12 more (40%) than the 30 days before'],
    [30, 42, '12 fewer (29%) than the 30 days before'],
    [0, 3, '3 fewer (100%) than the 30 days before'],
    [57, 1, '56 more than the 30 days before'],
    [1_001, 1_000, '1 more (under 1%) than the 30 days before'],
    [4, 4, 'The same as the 30 days before'],
    [0, 0, 'None in the 30 days before either'],
  ])('%i after %i: %s', (now, before, text) => {
    expect(changeText(now, before, { days: '30' })).toBe(text);
  });

  it('says less of money, and fewer of things', () => {
    const money = { days: '7', textOf: dollarText, isMoney: true } as const;
    expect(changeText(80_000, 100_000, money)).toBe('$200 less (20%) than the 7 days before');
  });

  it('writes large numbers so that they can be compared', () => {
    expect([0, 1_250, 8_430_049, 128_430_000].map(dollarText)).toEqual([
      '$0',
      '$13',
      '$84,300',
      '$1.28M',
    ]);
    expect([999, 1_284, 12_840, 1_200_000].map(shortText)).toEqual([
      '999',
      '1,284',
      '12.8K',
      '1.2M',
    ]);
    expect(shortDollars(1_284_000)).toBe('$12.8K');
    expect([0, 5, 412_300_000, 4_000_000_005].map(megabytes)).toEqual([
      '0 MB',
      'Less than 1 MB',
      '412 MB',
      '4,000 MB',
    ]);
  });

  it('names a day, or the first and the last day of a week', () => {
    expect(spanText({ from: '2026-12-03', to: '2026-12-03' })).toBe('Thu, Dec 3');
    expect(spanText({ from: '2026-12-23', to: '2026-12-29' })).toMatch(
      /^Dec 23(, 2026)? to Dec 29(, 2026)?$/,
    );
  });
});
