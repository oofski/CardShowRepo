import { expect, it } from 'vitest';

import { lastDays } from '../src/index.ts';

const at = (moment: string) => new Date(moment);

it('counts the days of the calendar on the clock of the place, with today', () => {
  // In Dallas it is still the evening of the day before.
  const now = at('2026-12-29T03:00:00Z');
  const ofDallas = lastDays({ days: 7, step: 1 }, 'America/Chicago', now);
  expect(ofDallas.map(({ from }) => from)).toEqual([
    '2026-12-22',
    '2026-12-23',
    '2026-12-24',
    '2026-12-25',
    '2026-12-26',
    '2026-12-27',
    '2026-12-28',
  ]);
  expect(ofDallas.at(-1)).toEqual({
    from: '2026-12-28',
    to: '2026-12-28',
    startsAt: at('2026-12-28T06:00:00Z'),
    endsAt: at('2026-12-29T06:00:00Z'),
  });
  expect(lastDays({ days: 7, step: 1 }, 'Pacific/Auckland', now).at(-1)?.from).toBe('2026-12-29');
});

it('gives 90 days in weeks, and only the first one is shorter', () => {
  const weeks = lastDays({ days: 90, step: 7 }, 'America/Chicago', at('2026-12-29T18:00:00Z'));
  expect(weeks).toHaveLength(13);
  expect(weeks[0]).toMatchObject({ from: '2026-10-01', to: '2026-10-06' });
  expect(weeks[1]).toMatchObject({ from: '2026-10-07', to: '2026-10-13' });
  expect(weeks.at(-1)).toMatchObject({ from: '2026-12-23', to: '2026-12-29' });
  for (const [index, week] of weeks.slice(1).entries()) {
    expect(week.startsAt).toEqual(weeks[index]?.endsAt); // nothing in between, and nothing twice
  }
});

it('knows that a day can have 23 or 25 hours, or no midnight', () => {
  const hours = (zone: string, now: string) =>
    lastDays({ days: 2, step: 1 }, zone, at(now)).map(
      ({ startsAt, endsAt }) => (endsAt.getTime() - startsAt.getTime()) / 3_600_000,
    );
  expect(hours('America/Chicago', '2026-03-09T12:00:00Z')).toEqual([23, 24]);
  expect(hours('America/Chicago', '2026-11-02T12:00:00Z')).toEqual([25, 24]);
  expect(hours('America/Havana', '2026-03-09T12:00:00Z')).toEqual([23, 24]);
});

it('gives the days before with the same count', () => {
  const [before, period] = lastDays(
    { days: 60, step: 30 },
    'America/Chicago',
    at('2026-12-29T18:00:00Z'),
  );
  expect(before).toMatchObject({ from: '2026-10-31', to: '2026-11-29' });
  expect(period).toMatchObject({ from: '2026-11-30', to: '2026-12-29' });
});
