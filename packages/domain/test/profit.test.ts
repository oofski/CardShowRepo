import { describe, expect, it } from 'vitest';

import { profitReport, reportMoments, saleProfit, type Takings } from '../src/index.ts';

const HOUR = 60 * 60 * 1_000;

describe('the days of a report', () => {
  const moments = (from: string | undefined, to: string | undefined, timeZone: string) => {
    const { start, end } = reportMoments({ from, to }, timeZone);
    const hours = start && end && (end.getTime() - start.getTime()) / HOUR;
    return [start?.toISOString(), end?.toISOString(), hours];
  };

  it.each([
    ['America/New_York', '2026-03-07', '2026-03-07', '2026-03-07T05:00', '2026-03-08T05:00', 24],
    ['America/New_York', '2026-03-08', '2026-03-08', '2026-03-08T05:00', '2026-03-09T04:00', 23],
    ['America/Chicago', '2026-11-01', '2026-11-01', '2026-11-01T05:00', '2026-11-02T06:00', 25],
    ['America/Phoenix', '2026-03-08', '2026-03-08', '2026-03-08T07:00', '2026-03-09T07:00', 24],
    // On this day the clock of Santiago goes from midnight straight to 01:00.
    ['America/Santiago', '2026-09-06', '2026-09-06', '2026-09-06T04:00', '2026-09-07T03:00', 23],
    ['America/Los_Angeles', '2026-12-31', '2027-01-01', '2026-12-31T08:00', '2027-01-02T08:00', 48],
  ])('in %s, %s to %s', (timeZone, from, to, start, end, hours) => {
    expect(moments(from, to, timeZone)).toEqual([`${start}:00.000Z`, `${end}:00.000Z`, hours]);
  });

  it('are open where none is given', () => {
    const zone = 'America/Chicago';
    expect(moments(undefined, undefined, zone)).toEqual([undefined, undefined, undefined]);
    expect(moments('2026-01-01', undefined, zone)[1]).toBeUndefined();
    expect(moments(undefined, '2026-01-01', zone)).toEqual([
      undefined,
      '2026-01-02T06:00:00.000Z',
      undefined,
    ]);
  });
});

describe('the profit', () => {
  const nothing: Takings = {
    knownCount: 0,
    knownRevenueCents: 0,
    knownCostCents: 0,
    unknownCount: 0,
    unknownRevenueCents: 0,
    expensesCents: 0,
  };
  const known = (count: number, revenue: number, cost: number) => ({
    ...nothing,
    knownCount: count,
    knownRevenueCents: revenue,
    knownCostCents: cost,
  });
  const unknown = { ...nothing, unknownCount: 1, unknownRevenueCents: 2_000 };
  const table = { ...nothing, expensesCents: 15_000 };

  it.each([
    ['nothing', [], 0],
    ['one sale', [known(1, 12_000, 7_000)], 5_000],
    ['sold for less than it cost', [known(1, 4_500, 6_000)], -1_500],
    ['a free card that was given away', [known(1, 0, 0)], 0],
    ['a sale without a cost', [unknown], 0],
    ['a sale with and one without', [known(1, 12_000, 7_000), unknown], 5_000],
    ['only expenses', [table], -15_000],
    ['everything', [known(2, 16_500, 13_000), unknown, table], -11_500],
    ['more than fits in 32 bits', [known(3, 3_000_000_000, 1), known(1, 5, 0)], 3_000_000_004],
  ])('%s', (_name, parts, profitCents) => {
    expect(profitReport(parts).profitCents).toBe(profitCents);
  });

  it('shows all that it is made of', () => {
    expect(profitReport([known(2, 16_500, 13_000), unknown, table])).toEqual({
      sales: { count: 3, revenueCents: 18_500 },
      ofKnownCost: { count: 2, revenueCents: 16_500, costCents: 13_000 },
      withoutCost: { count: 1, revenueCents: 2_000 },
      expensesCents: 15_000,
      profitCents: -11_500,
    });
  });

  it('of one sale is not known without its cost, which is not the same as 0', () => {
    expect([saleProfit(500, null), saleProfit(500, 0), saleProfit(500, 700)]).toEqual([
      null,
      500,
      -200,
    ]);
  });
});
