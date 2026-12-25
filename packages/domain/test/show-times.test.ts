import { describe, expect, it } from 'vitest';

import { cleanTimeZone, localDay, readShowDays, type ShowDay } from '../src/index.ts';

const CHICAGO = 'America/Chicago';
const day = (date: string, opens = '09:00', closes = '17:00'): ShowDay => ({ date, opens, closes });
const issuesOf = (days: ShowDay[], timeZone = CHICAGO) =>
  readShowDays(days, timeZone).problems.map(({ index, field, issue }) => [index, field, issue]);

describe('a time zone', () => {
  it.each([
    [CHICAGO, CHICAGO],
    ['america/chicago', CHICAGO],
    ['US/Central', CHICAGO], // Postgres does not know this name, and does not have to
    ['America/Los_Angeles', 'America/Los_Angeles'],
  ])('%s is %s', (name, clean) => {
    expect(cleanTimeZone(name)).toBe(clean);
  });

  it.each([
    'EST',
    'CST',
    'EST5EDT',
    'UTC',
    'GMT',
    '-05:00',
    'Etc/UTC',
    'etc/gmt+5',
    'Mars/Base',
    '',
  ])('%j is refused', (name) => {
    expect(cleanTimeZone(name)).toBeUndefined();
  });

  it('is accepted for every place that Node knows', () => {
    const names = Intl.supportedValuesOf('timeZone');
    expect(names.length).toBeGreaterThan(400);
    // The database wants the slash too.
    expect(names.filter((name) => !cleanTimeZone(name)?.includes('/'))).toEqual([]);
  });
});

describe('the days of a show', () => {
  it('follow the clock of the place when it goes forward', () => {
    const days = [day('2026-03-07'), day('2026-03-08')];
    const { hours, problems } = readShowDays(days, CHICAGO);
    expect(problems).toEqual([]);
    expect(hours).toEqual([
      { opensAt: '2026-03-07T15:00:00Z', closesAt: '2026-03-07T23:00:00Z' },
      { opensAt: '2026-03-08T14:00:00Z', closesAt: '2026-03-08T22:00:00Z' },
    ]);
    expect(hours.map((one) => localDay(one, CHICAGO))).toEqual(days);
  });

  it('follow it when it goes back', () => {
    const days = [day('2026-10-31'), day('2026-11-01')];
    const { hours } = readShowDays(days, CHICAGO);
    expect(hours.map((one) => one.opensAt)).toEqual([
      '2026-10-31T14:00:00Z',
      '2026-11-01T15:00:00Z',
    ]);
    expect(hours.map((one) => localDay(one, CHICAGO))).toEqual(days);
  });

  it('keep the local date when it is another day in UTC', () => {
    const late = day('2026-02-14', '10:00', '19:30');
    const { hours } = readShowDays([late], 'America/Los_Angeles');
    expect(hours[0]?.closesAt).toBe('2026-02-15T03:30:00Z');
    expect(hours.map((one) => localDay(one, 'America/Los_Angeles'))).toEqual([late]);
  });

  it('are put in order', () => {
    const { hours } = readShowDays([day('2026-02-15'), day('2026-02-14')], CHICAGO);
    expect(hours.map((one) => localDay(one, CHICAGO).date)).toEqual(['2026-02-14', '2026-02-15']);
  });

  it('can have a break', () => {
    const days = [day('2026-02-14', '09:00', '12:00'), day('2026-02-14', '14:00', '18:00')];
    expect(issuesOf(days)).toEqual([]);
  });

  it.each([
    ['a time that the clock skips', [day('2026-03-08', '02:30')], [0, 'opens', 'no_such_time']],
    [
      'a time that comes twice',
      [day('2026-10-31'), day('2026-11-01', '00:30', '01:30')],
      [1, 'closes', 'no_such_time'],
    ],
    ['a date that does not exist', [day('2026-02-30')], [0, 'date', 'no_such_date']],
    [
      'closing before opening',
      [day('2026-02-14', '09:00', '05:00')],
      [0, 'closes', 'before_opening'],
    ],
    [
      'closing when it opens',
      [day('2026-02-14', '09:00', '09:00')],
      [0, 'closes', 'before_opening'],
    ],
    ['the same day twice', [day('2026-02-14'), day('2026-02-14')], [1, 'opens', 'overlaps']],
    [
      'days that overlap, in any order',
      [day('2026-02-14', '12:00', '18:00'), day('2026-02-15'), day('2026-02-14', '09:00', '13:00')],
      [0, 'opens', 'overlaps'],
    ],
  ])('are refused with %s', (_, days, problem) => {
    expect(issuesOf(days)).toEqual([problem]);
  });
});
