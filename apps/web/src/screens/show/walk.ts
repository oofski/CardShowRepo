import { compareTables } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import type { Listing, Offer } from '../../api/schema.ts';
import { money } from '../../text/money.ts';
import { endOf } from '../deals/turns.ts';

export type ShowList = Answer<'GET /v1/shows/{showId}/mine'>;
export type Booth = Answer<'GET /v1/shows/{showId}/booths'>['booths'][number];

/** One card at a booth, and why somebody should look at it. */
export interface OnList {
  /** Of the item, or of the offer when nobody can say which item it is. */
  id: string;
  /**
   * counter: the seller asks for another price than this person has offered. hold: it is on hold for them. offered: their offer
   * waits for the seller. listed: they watch it or look for it.
   */
  kind: 'counter' | 'hold' | 'offered' | 'listed';
  /** Only while something runs out for this person. */
  ends: string | null;
  /** Missing when they neither watch it nor look for it. */
  listing: Listing | undefined;
  offer: Offer | undefined;
  /** An offer for it that runs online, for another price than that of the booth. */
  online: Offer | undefined;
  followId: string | null;
  wantIds: readonly string[];
  maxPriceCents: number | null;
}

/** One booth with all its cards. */
export interface Stop {
  /** Of the booth. */
  id: string;
  /** null = nobody knows it yet. */
  tableNumber: string | null;
  shop: string;
  cards: OnList[];
  mark: Mark['is'] | undefined;
  /** The one of them that they have got. */
  got?: string | undefined;
}

export interface Mark {
  is: 'seen' | 'got';
  /** The offers and holds that ran there at that moment. */
  runs: readonly string[];
  /** The card that they have got. */
  card?: string | undefined;
}
/** What this person has seen at one show, by the id of the booth. Only this phone knows it. */
export type Marks = Readonly<Record<string, Mark>>;

function kindOf({ status, isYourTurn }: Offer): OnList['kind'] {
  if (status !== 'open') return 'hold';
  return isYourTurn ? 'counter' : 'offered';
}

/** Whether it is about a card at a booth of this show, and still counts. */
const isAt = (showId: string, now: number) => (offer: Offer) => {
  const { you, channel, inCollection, status, hold, booth } = offer;
  if (you !== 'buyer' || channel !== 'booth' || inCollection || booth?.show.id !== showId) {
    return false;
  }
  if (status === 'open') return true;
  return hold?.isActive === true && Date.parse(hold.expiresAt ?? '') > now;
};

/** They bargain about the price online, which says nothing about where somebody has to be. */
const isOnline = ({ you, channel, inCollection, status }: Offer) =>
  you === 'buyer' && channel === 'online' && !inCollection && status === 'open';
const byItem = (offers: readonly Offer[]) =>
  new Map(offers.flatMap((one) => (one.itemId ? [[one.itemId, one]] : [])));

const timeOf = ({ ends }: OnList) => (ends === null ? Infinity : Date.parse(ends));
const firstEnd = ({ cards }: Stop) => Math.min(...cards.map(timeOf));
/** What somebody has made an offer for stands before what they only look at. */
const rankOf = ({ kind, online }: OnList) => Number(kind === 'listed' && !online);
const byTime = (a: number, b: number) => Math.sign(a - b) || 0; // two that never end are the same

/** The offers and holds that run out for this person at a booth. */
export const runsAt = ({ cards }: Pick<Stop, 'cards'>): string[] =>
  cards.flatMap(({ ends, offer }) => (ends !== null && offer ? [offer.id] : []));

interface WalkInput {
  showId: string;
  list: Pick<ShowList, 'cards' | 'holds'>;
  /** What this person has offered, and what has come back. */
  offers: readonly Offer[];
  /** All of the show, for the name of one that is seen when its card is not in the list any more. */
  booths: readonly Booth[];
  marks: Marks;
  /** People can pay online. As long as they cannot, nothing says a word about it. */
  payments: boolean;
  now: number;
}

/**
 * The way through the hall. First where a clock runs, the shortest one on top, so that nobody is sent to booth 14 while a hold
 * at booth 7 runs out. Then by number. What is seen stands at the end, and comes back when a new clock begins there.
 */
export function listStops({ showId, list, offers, booths, marks, payments, now }: WalkInput): {
  open: Stop[];
  done: Stop[];
} {
  const known = [...new Map([...list.holds, ...offers].map((one) => [one.id, one])).values()];
  const present = known.filter(isAt(showId, now));
  const offerOf = byItem(present);
  const onlineOf = byItem(payments ? known.filter(isOnline) : []);
  const stops = new Map<string, Stop>();
  const put = (
    place: { id: string; tableNumber: string | null },
    shop: string,
    card: Pick<OnList, 'id' | 'offer'> & Partial<OnList>,
  ) => {
    const { offer } = card;
    const kind = offer ? kindOf(offer) : 'listed';
    const stop = stops.get(place.id) ?? { ...place, shop, cards: [], mark: undefined };
    stop.cards.push({
      listing: undefined,
      online: undefined,
      followId: null,
      wantIds: [],
      maxPriceCents: null,
      ...card,
      kind,
      ends: offer && kind !== 'offered' ? endOf({ offer }) : null,
    });
    stops.set(place.id, stop);
  };

  const listed = new Set(list.cards.map(({ listing }) => listing.id));
  for (const { listing, ...why } of list.cards) {
    const booth = listing.booths.find(({ show }) => show.id === showId);
    if (booth === undefined) continue;
    const { id, tableNumber } = booth;
    const { id: itemId } = listing;
    const [offer, online] = [offerOf.get(itemId), onlineOf.get(itemId)];
    const card = { ...why, id: itemId, listing, offer, online };
    put({ id, tableNumber }, listing.seller.displayName, card);
  }
  for (const offer of present) {
    if (offer.booth === null || (offer.itemId !== null && listed.has(offer.itemId))) continue;
    const { id, tableNumber } = offer.booth;
    put({ id, tableNumber }, offer.other.displayName, { id: offer.itemId ?? offer.id, offer });
  }

  const byNumber = (a: Stop, b: Stop) =>
    compareTables(a.tableNumber, b.tableNumber) || a.shop.localeCompare(b.shop);
  for (const stop of stops.values()) {
    stop.cards.sort((a, b) => byTime(timeOf(a), timeOf(b)) || rankOf(a) - rankOf(b));
    const mark = marks[stop.id];
    if (mark && runsAt(stop).every((id) => mark.runs.includes(id))) {
      stop.mark = mark.is;
      stop.got = mark.card;
    }
  }
  const empty = booths
    .filter(({ id }) => marks[id] && !stops.has(id))
    .map(({ id, tableNumber, seller }): Stop => {
      const { displayName: shop } = seller;
      return { id, tableNumber, shop, cards: [], mark: marks[id]?.is };
    });
  const all = [...stops.values(), ...empty];
  return {
    open: all
      .filter(({ mark }) => mark === undefined)
      .sort((a, b) => byTime(firstEnd(a), firstEnd(b)) || byNumber(a, b)),
    done: all.filter(({ mark }) => mark !== undefined).sort(byNumber),
  };
}

/**
 * What whoever types its number sees of a booth. Their own cards first, with the same words as in the list, or somebody who
 * stands there reads $85 while the seller asks $80 of them. `here`: the first cards of the booth as they are now. They are
 * newer than the list, so what is not among them any more is gone, unless there are more. Free ones come before what others
 * have on hold.
 */
export function whatIsAt(
  own: readonly OnList[],
  here: Pick<Answer<'GET /v1/listings'>, 'listings' | 'next'> | undefined,
): { own: OnList[]; others: Listing[] } {
  const { listings = [], next = 'unknown' } = here ?? {};
  const present = new Map(listings.map((listing) => [listing.id, listing]));
  const isGone = ({ id, ends, listing }: OnList) =>
    ends === null && listing !== undefined && next === null && !present.has(id);
  const isOwn = new Set(own.map(({ id }) => id));
  return {
    own: own
      .filter((card) => !isGone(card))
      .map((card) => ({ ...card, listing: present.get(card.id) ?? card.listing })),
    others: listings
      .filter(({ id }) => !isOwn.has(id))
      .toSorted((a, b) => Number(a.isOnHold) - Number(b.isOnHold)),
  };
}

/** Beside the heading: how far somebody is. */
export function toGo(open: number, done: number): string | undefined {
  if (open === 0) return done === 0 ? undefined : 'All seen';
  return `${open} ${open === 1 ? 'booth' : 'booths'} to go`;
}

/** Why it is in the list, when no clock runs. Undefined for a card that they only watch: the price says enough. */
export function whyText({
  kind,
  offer,
  online,
  wantIds,
  maxPriceCents,
}: Pick<OnList, 'kind' | 'offer' | 'online' | 'wantIds' | 'maxPriceCents'>): string | undefined {
  if (kind === 'offered' && offer) return `You offered ${money(offer.amountCents)}`;
  if (online) return onlineText(online);
  if (wantIds.length === 0) return undefined;
  return maxPriceCents === null ? 'Want list' : `Want list, up to ${money(maxPriceCents)}`;
}

/** Beside the price of the booth it has to say that it is the one for online, and what comes on top of it. */
function onlineText({ isYourTurn, amountCents, shippingPaidBy, shippingCents }: Offer): string {
  const text = `${isYourTurn ? 'They ask' : 'You offered'} ${money(amountCents)} online`;
  return shippingPaidBy === 'buyer' ? `${text}, and ${money(shippingCents)} for shipping` : text;
}
