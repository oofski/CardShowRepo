import { cleanTimeZone } from '@app/domain';

import { dateIn, dayText } from '../../text/times.ts';

export const PERIODS = ['month', 'last_month', 'year', 'all', 'days'] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_NAMES: Record<Period, string> = {
  month: 'This month',
  last_month: 'Last month',
  year: 'This year',
  all: 'All time',
  days: 'Choose days',
};

export interface Days {
  from?: string;
  to?: string;
}

/** The days of a report belong to the place where the phone is. Some phones only know a time and no place. */
export const phoneZone = (): string =>
  cleanTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'Africa/Abidjan'; // which is UTC all year

export const today = (now: number): string => dateIn(phoneZone(), now);

/** The first and the last day. A month that goes on has no last one yet, so that a sale of tonight is in it. */
export function daysOf(period: Exclude<Period, 'days'>, day: string): Days {
  const month = `${day.slice(0, 7)}-01`;
  if (period === 'month') return { from: month };
  if (period === 'year') return { from: `${day.slice(0, 4)}-01-01` };
  if (period === 'all') return {};
  const last = new Date(`${month}T00:00Z`);
  last.setUTCDate(0); // the day before the first one
  const to = last.toISOString().slice(0, 10);
  return { from: `${to.slice(0, 7)}-01`, to };
}

/** Dec 1, for a day without a time. */
export const calendarDay = (day: string): string => dayText(`${day}T12:00`);
