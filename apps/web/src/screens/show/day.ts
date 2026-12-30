import type { Show } from '../../api/schema.ts';
import { dateIn } from '../../text/times.ts';

type Timed = Pick<Show, 'days' | 'timeZone'>;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** "Closes in 40 min", for the last hour of a day. Undefined before that, and while it is closed. */
export function closesIn({ days }: Pick<Timed, 'days'>, now: number): string | undefined {
  const day = days.find(({ closesAt }) => Date.parse(closesAt) > now);
  if (day === undefined || Date.parse(day.opensAt) > now) return undefined;
  const minutes = Math.ceil((Date.parse(day.closesAt) - now) / MINUTE_MS);
  return minutes > 60 ? undefined : `Closes in ${minutes} min`;
}

/** "In 10 days", by the calendar of the show and not by hours: whoever looks in the evening before reads "Tomorrow". */
export function daysUntil({ days, timeZone }: Timed, now: number): string {
  const [first, today] = [days[0]?.date, dateIn(timeZone, now)].map((date) =>
    Date.parse(`${date}T00:00Z`),
  );
  const count = Math.round(((first ?? 0) - (today ?? 0)) / DAY_MS);
  if (count <= 0) return 'Today';
  return count === 1 ? 'Tomorrow' : `In ${count} days`;
}
