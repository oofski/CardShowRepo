import { describe, expect, it } from 'vitest';

import { shortDollars } from '../src/screens/admin/numbers.ts';
import { drawSales, nearestTo, RADIUS, type Sale } from '../src/screens/browse/sales-chart.ts';

const YEAR = { from: '2025-12-30', to: '2026-12-29' };
const MONTH = { from: '2026-11-30', to: '2026-12-29' };
const DAY = 86_400_000;
/** So many days after the first one. */
const dayOf = (index: number, { from } = YEAR) =>
  new Date(Date.parse(from) + index * DAY).toISOString().slice(0, 10);

/** The oldest first, spread over the year, and none is higher than $1,250. */
const some = (count: number): Sale[] =>
  Array.from({ length: count }, (_, index) => ({
    soldOn: dayOf(Math.round((index * 364) / Math.max(count - 1, 1))),
    totalCents: 40_000 + ((index * 7_919) % 85_001),
  }));

/** A phone, a small phone, and both of them with letters twice as large. */
const ROOMS = [
  { width: 326, height: 176, rem: 16 },
  { width: 254, height: 176, rem: 16 },
  { width: 326, height: 352, rem: 32 },
  { width: 254, height: 352, rem: 32 },
  { width: 110, height: 352, rem: 32 },
  { width: 1_126, height: 176, rem: 16 },
];
const [phone = { width: 0, height: 0, rem: 0 }] = ROOMS;
const draw = (sales: readonly Sale[], days = YEAR, room = phone) =>
  drawSales(sales, days, room, { textOf: shortDollars, unit: 100 });

/** Every corner of the line. */
const cornersOf = (path: string) =>
  Array.from(path.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g), ([, x, y]) => ({
    x: Number(x),
    y: Number(y),
  }));

describe('the chart with the sales', () => {
  it.each([
    ['one sale', some(1), YEAR],
    ['four sales', some(4), YEAR],
    ['five sales', some(5), YEAR],
    ['five hundred sales', some(500), YEAR],
    ['one price', some(6).map((sale) => ({ ...sale, totalCents: 40_000 })), YEAR],
    ['a price of nothing', [{ soldOn: dayOf(3), totalCents: 0 }], YEAR],
    [
      'two on one day',
      [30_000, 41_000].map((totalCents) => ({ soldOn: dayOf(100), totalCents })),
      YEAR,
    ],
    [
      'the first and the last day',
      [MONTH.from, MONTH.to].map((soldOn) => ({ soldOn, totalCents: 1_000_000_000 })),
      MONTH,
    ],
  ])('has no dot outside, and one for each: %s', (_, sales, days) => {
    for (const room of ROOMS) {
      const { dots, left, right, base, lines } = draw(sales, days, room);
      expect(dots).toHaveLength(sales.length);
      expect(left).toBeGreaterThan(0);
      for (const { x, y } of dots) {
        expect(x - RADIUS).toBeGreaterThanOrEqual(Math.min(left, room.width));
        expect(x + RADIUS).toBeLessThanOrEqual(Math.max(right, left + 2 * RADIUS + 10));
        expect(y - RADIUS).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(base);
        expect(y + RADIUS).toBeLessThanOrEqual(room.height);
        expect(y).toBeGreaterThanOrEqual((lines[1]?.y ?? 0) - 0.01);
      }
    }
  });

  it('stays inside of a room for a phone, also with large letters', () => {
    for (const room of ROOMS.filter(({ width }) => width > 200)) {
      const { dots, right } = draw(some(500), YEAR, room);
      expect(right).toBeLessThanOrEqual(room.width);
      for (const { x } of dots) expect(x + RADIUS).toBeLessThanOrEqual(room.width);
    }
  });

  it('has a line from five days on, through the highest sale of each day', () => {
    for (const count of [0, 1, 4]) expect(draw(some(count)).path).toBe('');
    for (const count of [5, 500]) {
      const sales = some(count);
      const { path, dots } = draw(sales);
      const corners = cornersOf(path);
      const days = [...new Set(sales.map(({ soldOn }) => soldOn))];
      expect(days.length).toBeGreaterThanOrEqual(5);
      expect(corners).toHaveLength(days.length);
      expect(path.match(/M/g)).toHaveLength(1);
      for (const [index, { x, y }] of corners.entries()) {
        const ofDay = dots.filter((_, at) => sales[at]?.soldOn === days[index]);
        expect(x).toBeCloseTo(ofDay[0]?.x ?? NaN, 1);
        expect(y).toBeCloseTo(Math.min(...ofDay.map((dot) => dot.y)), 1); // the highest one
      }
    }
  });

  it('has no line for five sales of fewer days, and never one that goes up and down within a day', () => {
    const of = (...days: number[]) =>
      draw(days.map((day, index) => ({ soldOn: dayOf(day), totalCents: 9_000 + index * 100 })));
    expect(of(1, 1, 2, 3, 4).path).toBe('');
    const xs = cornersOf(of(1, 1, 2, 3, 4, 4, 5).path).map(({ x }) => x);
    expect(xs).toHaveLength(5);
    expect(new Set(xs).size).toBe(5);
  });

  it('puts a sale where its day and its price are', () => {
    const { dots, base, lines } = draw([
      { soldOn: dayOf(0), totalCents: 20_000 },
      { soldOn: dayOf(182), totalCents: 40_000 },
      { soldOn: dayOf(364), totalCents: 30_000 },
    ]);
    expect(lines.map(({ text }) => text)).toEqual(['$200', '$400']);
    expect(dots[0]?.y).toBeCloseTo(lines[0]?.y ?? NaN);
    expect(dots[1]?.y).toBeCloseTo(lines[1]?.y ?? NaN);
    expect(dots[2]?.y).toBeCloseTo(((lines[0]?.y ?? NaN) + (lines[1]?.y ?? NaN)) / 2);
    expect(base - (dots[0]?.y ?? NaN)).toBeCloseTo((base - (dots[1]?.y ?? NaN)) / 2);
    expect(dots[1]?.x).toBeCloseTo(((dots[0]?.x ?? NaN) + (dots[2]?.x ?? NaN)) / 2);
  });

  it('puts two of one day above each other, and each day has as much room as the next', () => {
    const { dots } = draw(
      [0, 1, 1, 2].map((index) => ({ soldOn: dayOf(index, MONTH), totalCents: 9_000 + index })),
      MONTH,
    );
    const [first = NaN, second = NaN, same = NaN, third = NaN] = dots.map(({ x }) => x);
    expect(second).toBe(same);
    expect(second - first).toBeGreaterThan(5);
    expect(third - second).toBeCloseTo(second - first);
  });

  it('keeps days in their place when a clock goes back or forward an hour', () => {
    const { dots } = draw(
      ['2026-03-07', '2026-03-08', '2026-03-09', '2026-11-01', '2026-11-02'].map((soldOn) => ({
        soldOn,
        totalCents: 5_000,
      })),
    );
    const xs = dots.map(({ x }) => x);
    const steps = [0, 1, 3].map((index) => (xs[index + 1] ?? NaN) - (xs[index] ?? NaN));
    for (const step of steps) expect(step).toBeCloseTo(steps[0] ?? NaN);
  });
});

describe('what a finger or a mouse means', () => {
  const dots = [
    { x: 10, y: 10 },
    { x: 50, y: 10 },
    { x: 50, y: 90 },
  ];
  it('is the nearest dot', () => {
    expect(nearestTo({ x: 0, y: 0 }, dots)).toBe(0);
    expect(nearestTo({ x: 48, y: 30 }, dots)).toBe(1);
    expect(nearestTo({ x: 300, y: 80 }, dots)).toBe(2);
  });
});
