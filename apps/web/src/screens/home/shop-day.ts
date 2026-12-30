import type { Answer } from '../../api/call.ts';
import type { Offer } from '../../api/schema.ts';
import type { Copy, Hold, Table } from '../../offline/copy.ts';
import type { Entry } from '../../offline/entries.ts';
import { dateIn, showDay } from '../../text/times.ts';
import type { Offers } from '../deals/shop-offers.ts';
import { canSayYes, isHolding } from '../deals/turns.ts';
import { isHolding as isInTime, type Line } from '../stock/stock.ts';
import { pickShow } from './show-now.ts';

// What a seller sees first, worked out of what the API and this phone know. Nothing in here asks the browser or the API.

interface About {
  now: number;
  payments: boolean;
}

// ---- What waits ----

/** The offers that this shop can answer now, what ends first at the top. */
export const toAnswer = (offers: readonly Offer[], about: About): Offer[] =>
  offers
    .filter((offer) => offer.isYourTurn && canSayYes(offer, about))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || 0);

/** What goes on without this shop, in one line: "2 on hold, waiting on 1 answer". Undefined when there is nothing. */
export function quietText(offers: readonly Offer[], about: About): string | undefined {
  const held = offers.filter(isHolding).length;
  const asked = offers.filter((offer) => !offer.isYourTurn && canSayYes(offer, about)).length;
  const answers = `waiting on ${asked} ${asked === 1 ? 'answer' : 'answers'}`;
  const text = [held > 0 && `${held} on hold`, asked > 0 && answers].filter(Boolean).join(', ');
  return text === '' ? undefined : text.replace(/^w/, 'W');
}

// ---- The own cards ----

export interface Stock {
  /** The newest first. */
  forSale: Line[];
  /** What they ask together, without those that say "Ask me". */
  askCents: number;
  withoutPrice: number;
  /** Not sold, and nobody can buy them: only the shop sees them, or they are coming soon. */
  hidden: number;
}

/** The same rule as on the page of a card: everybody can buy it, or could without the hold. */
const isForSale = ({ item }: Line): boolean =>
  item !== undefined &&
  item.removal === null &&
  (item.visibility === 'live' || item.visibility === 'next_show');

export function stockOfShop(lines: readonly Line[]): Stock {
  const unsold = lines.filter(({ sale }) => sale === undefined);
  const forSale = unsold.filter(isForSale);
  return {
    forSale,
    askCents: forSale.reduce((sum, { priceCents }) => sum + (priceCents ?? 0), 0),
    withoutPrice: forSale.filter(({ priceCents }) => priceCents === null).length,
    hidden: unsold.length - forSale.length,
  };
}

/**
 * Who has this card on hold. Undefined = nobody, null = the phone does not know who. The offers decide, as on the page of a
 * card (D78): they are asked for every half minute, and the copy on the phone can be ten minutes old. Only a copy that is
 * newer than they are can know of one more.
 */
export function holdOn(
  { id, isHeld }: Pick<Line, 'id' | 'isHeld'>,
  { all, at }: Pick<Offers, 'all' | 'at'>,
  { holds, loadedAt }: Pick<Copy, 'holds' | 'loadedAt'>,
  now: number,
): Hold | null | undefined {
  const isThis = (one: Hold) => one.itemId === id && isInTime(one, now);
  const found = all?.find((one) => isHolding(one) && isThis(one));
  if (found !== undefined) return found;
  if (!isHeld || (all !== undefined && at >= loadedAt)) return undefined;
  return holds.find(isThis) ?? null;
}

// ---- The booth ----

/**
 * Where this shop stands: at the show where this phone is, or at the only one that is on, or next. `several`: it is at more
 * than one now, and nobody has said at which one this phone is. The copy on the phone can be from before the doors opened.
 */
export function boothsOf(
  tables: readonly Table[],
  chosen: string | undefined,
  now: number,
): { booth: Table | undefined; several: Table[] } {
  const all = tables
    .filter(({ status, show }) => status !== 'refused' && Date.parse(show.endsAt) > now)
    .map((one) => ({
      ...one,
      show: { ...one.show, isOn: Date.parse(one.show.startsAt) <= now },
    }))
    .sort((a, b) => Date.parse(a.show.startsAt) - Date.parse(b.show.startsAt) || 0);
  const { show, several } = pickShow(
    all.map((one) => one.show),
    chosen,
  );
  return {
    booth: all.find((one) => one.show.id === show?.id),
    several: several > 0 ? all.filter((one) => one.show.isOn && !one.show.isCancelled) : [],
  };
}

// ---- The money ----

export type Lately = Answer<'GET /v1/seller/sold-lately'>;
type Day = Lately['days'][number];

/** `today`: undefined when the answer is of another day by now. */
export function readDays(
  { timeZone, days }: Lately,
  now: number,
): {
  today: Day | undefined;
  /** Wed, Thu and so on, and Today. */
  days: (Day & { name: string })[];
  count: number;
  sumCents: number;
} {
  const today = dateIn(timeZone, now);
  return {
    today: days.find(({ date }) => date === today),
    days: days.map((day) => ({
      ...day,
      name: day.date === today ? 'Today' : showDay(day.date).slice(0, 3),
    })),
    count: days.reduce((sum, { count }) => sum + count, 0),
    sumCents: days.reduce((sum, { revenueCents }) => sum + revenueCents, 0),
  };
}

/** How high a day stands next to the best one, from 0 to 1. */
export const shareOf = (cents: number, most: number): number => (most === 0 ? 0 : cents / most);

/** So many sales of this shop are only on this phone. The API does not know them, so they are in no sum. */
export const onPhone = (waiting: readonly Entry[], sellerId: string): number =>
  waiting.filter(
    (entry) => entry.kind === 'sale' && entry.state !== 'done' && entry.sellerId === sellerId,
  ).length;
