import type { Show } from '../../api/schema.ts';
import { dateIn, showDay, showHour } from '../../text/times.ts';

type Timed = Pick<Show, 'days' | 'isOn' | 'timeZone'>;

export interface ShowNow {
  /** Its doors are open at this moment. A show is on in the night between its days too. */
  isOpen: boolean;
  /** "Open until 6:00 PM", "Closed, opens tomorrow at 10:00 AM" or "Sat, Jan 9", on the clock of the show. */
  text: string;
}

const DAY_MS = 86_400_000;

/** How a show is now, in a few words. */
export function showNow({ days, isOn, timeZone }: Timed, now: number): ShowNow {
  const next = days.find(({ closesAt }) => Date.parse(closesAt) > now);
  if (next === undefined) return { isOpen: false, text: 'Over' };
  if (Date.parse(next.opensAt) <= now) {
    return { isOpen: true, text: `Open until ${showHour(next.closes)}` };
  }
  const [today, tomorrow] = [now, now + DAY_MS].map((moment) => dateIn(timeZone, moment));
  const day =
    next.date === today ? 'today' : next.date === tomorrow ? 'tomorrow' : showDay(next.date);
  if (isOn) return { isOpen: false, text: `Closed, opens ${day} at ${showHour(next.opens)}` };
  const isSoon = day === 'today' || day === 'tomorrow';
  return { isOpen: false, text: isSoon ? `Opens ${day} at ${showHour(next.opens)}` : day };
}

const QUARTER_MS = 15 * 60_000;

/**
 * The next moment at which showNow() can say something else: the doors open or close, or a new day begins. Everywhere on
 * earth that is at a quarter of an hour.
 */
export function nextChange({ days }: Pick<Timed, 'days'>, now: number): number {
  const doors = days.flatMap((day) => [Date.parse(day.opensAt), Date.parse(day.closesAt)]);
  const quarter = (Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS;
  return Math.min(quarter, ...doors.filter((time) => time > now));
}

/**
 * The show to speak of: the one where this phone is, or the only one that is on, or the next one. `several`: so many are
 * on, and nobody has said at which one they are.
 */
export function pickShow<T extends Pick<Show, 'id' | 'isOn' | 'isCancelled'>>(
  shows: readonly T[],
  chosen: string | undefined,
): { show: T | undefined; several: number } {
  const all = shows.filter(({ isCancelled }) => !isCancelled);
  const on = all.filter(({ isOn }) => isOn);
  const here = on.find(({ id }) => id === chosen);
  if (here === undefined && on.length > 1) return { show: undefined, several: on.length };
  return { show: here ?? on[0] ?? all[0], several: 0 };
}

type Here = Pick<Show, 'id' | 'isOn'> | undefined;

interface Placed {
  show: Pick<Show, 'id' | 'name'>;
}
/** The name of the show of a booth, for whoever is not there. Undefined where this phone is: there the number says enough. */
export const showNameOf = ({ show }: Placed, here: Here): string | undefined =>
  show.id === here?.id ? undefined : show.name;

/**
 * At which booth somebody finds a card. Whoever is at a show looks for it there, and the same number at another show would
 * send them to the wrong one. `booths`: only those at a show that is on. `here`: the show of pickShow().
 */
export const boothFor = <T extends Placed>(booths: readonly T[], here: Here): T | undefined =>
  booths.find(({ show }) => show.id === here?.id) ?? (here?.isOn ? undefined : booths[0]);

/** For the middle of a line: "open until 6:00 PM". A day keeps its capital letter. */
export const inLine = (text: string): string =>
  text.replace(/^(?:Open|Opens|Closed|Over)\b/, (word) => word.toLowerCase());
