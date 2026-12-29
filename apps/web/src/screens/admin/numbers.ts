import { showDay } from '../../text/times.ts';
import { calendarDay } from '../shop/days.ts';

export const DAYS = ['7', '30', '90'] as const;
export type Days = (typeof DAYS)[number];

const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const SHORT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const LARGE = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export const countText = (count: number): string => WHOLE.format(count);
/** Of many cards together, so without the cents: $84,300, and $1.28M from a million on. */
export const dollarText = (cents: number): string => {
  const dollars = Math.round(cents / 100);
  return `$${dollars < 1_000_000 ? WHOLE.format(dollars) : LARGE.format(dollars)}`;
};
/** For the few numbers in a chart: 1,284, and 12.8K from ten thousand on. */
export const shortText = (count: number): string =>
  count < 10_000 ? WHOLE.format(count) : SHORT.format(count);
export const shortDollars = (cents: number): string => `$${shortText(Math.round(cents / 100))}`;

/**
 * "12 more (40%) than the 30 days before". Without a percentage when there was nothing before, and also when it says
 * nothing any more, such as 5,600%.
 */
export function changeText(
  now: number,
  before: number,
  {
    days,
    textOf = countText,
    isMoney = false,
  }: { days: Days; textOf?: typeof countText; isMoney?: boolean },
): string {
  const those = `the ${days} days before`;
  const difference = Math.abs(now - before);
  if (difference === 0) return now === 0 ? `None in ${those} either` : `The same as ${those}`;
  const more = now > before ? 'more' : isMoney ? 'less' : 'fewer';
  const share = before === 0 ? undefined : Math.round((difference / before) * 100);
  const percent =
    share === undefined || share > 999 ? '' : ` (${share === 0 ? 'under 1' : share}%)`;
  return `${textOf(difference)} ${more}${percent} than ${those}`;
}

export interface Span {
  from: string;
  to: string;
}
/** Thu, Dec 3, or Dec 23 to Dec 29 */
export const spanText = ({ from, to }: Span): string =>
  from === to ? showDay(from) : `${calendarDay(from)} to ${calendarDay(to)}`;

/** Photos in megabytes, as the bill of the storage counts them. */
export function megabytes(bytes: number): string {
  if (bytes === 0) return '0 MB';
  return bytes < 1e6 ? 'Less than 1 MB' : `${WHOLE.format(bytes / 1e6)} MB`;
}
