/**
 * Every time that somebody reads. A show has its own clock: its days and hours come as text, and we show them as they
 * are. Everything else is on the clock of the phone.
 */
const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-US', options);
  // Browsers put a narrow space before AM and PM, which not every font has.
  return (at: Date) => formatter.format(at).replaceAll('\u202f', ' ');
};
const TIME = format({ hour: 'numeric', minute: '2-digit' });
const WEEKDAY = format({ weekday: 'short' });
const DAY = format({ month: 'short', day: 'numeric' });
const DAY_AND_YEAR = format({ month: 'short', day: 'numeric', year: 'numeric' });
const MONTH = format({ month: 'long', year: 'numeric', timeZone: 'UTC' });
const SHOW_DAY = format({ weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A moment, as the API sends it or in milliseconds. */
export type Moment = string | number;

const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const DAY_MS = 86_400_000;

/** 2:47 PM, or with its day when that is not today: Tue 2:47 PM, Jan 9, 2:47 PM */
export function timeText(moment: Moment, now = Date.now()): string {
  const at = new Date(moment);
  const time = TIME(at);
  if (isSameDay(at, new Date(now))) return time;
  const isNear = Math.abs(at.getTime() - now) < 6 * DAY_MS;
  return isNear ? `${WEEKDAY(at)} ${time}` : `${DAY(at)}, ${time}`;
}

/** Jan 2, or Jan 2, 2025 when that is another year. */
export function dayText(moment: Moment, now = Date.now()): string {
  const at = new Date(moment);
  return at.getFullYear() === new Date(now).getFullYear() ? DAY(at) : DAY_AND_YEAR(at);
}

/** Of a sale: 2026-01-02 -> Jan 2. It is only a day, so it is the same one on every clock: noon of it where the phone is. */
export const soldDay = (day: string): string => dayText(`${day}T12:00`);

/** 2026-12 -> December 2026 */
export const monthText = (month: string): string => MONTH(new Date(`${month}-01T00:00Z`));

/** 0:45, 12 min, 5 h, 3 days. Never less than nothing. */
export function leftText(until: Moment, now: number): string {
  const seconds = Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1_000));
  if (seconds < 120) return `${Math.trunc(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  if (seconds < 7_200) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3_600)} h`;
  return `${Math.round(seconds / 86_400)} days`;
}

/** 2026-01-03 -> Sat, Jan 3 */
export const showDay = (date: string): string => SHOW_DAY(new Date(`${date}T00:00Z`));

/** 09:00 -> 9:00 AM */
export function showHour(time: string): string {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const suffix = hour < 12 ? 'AM' : 'PM';
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

interface Day {
  date: string;
  opens: string;
  closes: string;
  opensAt: string;
  closesAt: string;
}

/** Sat, Jan 3 to Sun, Jan 4 */
export function showDays(days: readonly Pick<Day, 'date'>[]): string {
  const [first, last] = [days[0], days.at(-1)];
  if (first === undefined || last === undefined) return '';
  return first === last ? showDay(first.date) : `${showDay(first.date)} to ${showDay(last.date)}`;
}

/** 9:00 AM to 5:00 PM */
export const showHours = ({ opens, closes }: Pick<Day, 'opens' | 'closes'>): string =>
  `${showHour(opens)} to ${showHour(closes)}`;

/** The day of a moment on another clock, such as 2026-01-03. */
export const dateIn = (timeZone: string, moment: Moment): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date(moment)); // Sweden writes dates like that

/** Open today 9:00 AM to 5:00 PM, or the next day that it opens: Sun, Jan 4, 10:00 AM to 4:00 PM */
export function openText(
  { days, timeZone }: { days: readonly Day[]; timeZone: string },
  now: number,
): string | undefined {
  const next = days.find(({ closesAt }) => Date.parse(closesAt) > now);
  if (next === undefined) return undefined;
  const isToday = next.date === dateIn(timeZone, now);
  return isToday ? `Open today ${showHours(next)}` : `${showDay(next.date)}, ${showHours(next)}`;
}
