import { cardIdentityKey, isSamePlayer } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import type { BidForSeller, Offer } from '../../api/schema.ts';
import type { Item } from '../../offline/copy.ts';
import { gradeText } from '../../text/card-name.ts';
import { copyName } from '../../text/copy-name.ts';
import { money, priceText } from '../../text/money.ts';
import { placeText, tableText } from '../../text/place.ts';
import { dateIn, showDay } from '../../text/times.ts';

// What a seller sees about one card in one grade. Nothing in here asks the browser or the API.

export type Market = Answer<'GET /v1/cards/{cardId}/market'>;
export type Group = Market['grades'][number];
export type Slab = Group['slab'];
export type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Point = Answer<'GET /v1/cards/{cardId}/sales-history'>['points'][number];

/** Two copies of the same grade. A slab whose grade nobody has said is like no other one. */
export const isSameSlab = (
  one: { grader: string; grade: string | null } | null,
  other: Slab,
): boolean =>
  one === null || other === null
    ? one === other
    : one.grader === other.grader && one.grade === other.grade;

/** Only for comparing. */
const plain = (cardNumber: string) => cardNumber.replaceAll(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/**
 * What the shop has of this card or box, in all grades. A card that somebody has typed in and shows to nobody yet has an id
 * of its own, so it counts by its name too.
 */
export function stockOf(
  items: readonly Item[],
  { card, sealedProduct }: Pick<Market, 'card' | 'sealedProduct'>,
): readonly Item[] {
  if (sealedProduct) {
    const { id, upc } = sealedProduct;
    return items.filter(
      ({ sealedProduct: box }) =>
        box !== null && (box.id === id || (upc !== null && box.upc === upc)),
    );
  }
  if (card === null) return [];
  const key = cardIdentityKey(card);
  const number = plain(card.cardNumber);
  return items.filter(
    ({ card: own }) =>
      own !== null &&
      (own.id === card.id ||
        // First what is quick: a shop can have thousands.
        (plain(own.cardNumber) === number &&
          cardIdentityKey(own) === key &&
          isSamePlayer(own, card))),
  );
}

/** Any own copy, and its grade. */
export interface InGrade {
  id: string;
  /** Its grade is missing while nobody has said it. */
  slab: { grader: NonNullable<Slab>['grader']; grade: string | null } | null;
}

/**
 * Whether an own copy is on hold. Every hold comes from an offer, also that of a bid that was taken and of a card that is
 * not paid yet, and the page looks at the offers again and again. So they decide. Only what is newer than they are can know
 * of one more. `offers`: for all that the shop has, and undefined while the page does not know them. `offersAt`: from when.
 */
export function holdsBy(offers: readonly Offer[] | undefined, offersAt: number) {
  const held = new Set(offers?.filter(isHolding).map(({ itemId }) => itemId));
  return (id: string, isOnHold: boolean, seenAt: number): boolean =>
    held.has(id) || (isOnHold && (offers === undefined || seenAt > offersAt));
}
export const isHolding = ({ hold }: Offer): boolean => hold?.isActive === true;

/**
 * The market with the prices of the copies that the page has, for the grades of which it has all. The two come in two
 * answers, and no number may contradict the next one. By the rule of the API: one on hold is not to be had, and one that is
 * coming soon has no price.
 */
export function withAsks<T extends Pick<Market, 'grades'>>(
  market: T,
  listings: readonly Listing[],
  isWhole: (slab: Slab) => boolean,
): T {
  const grades = market.grades.map((group) => {
    if (!isWhole(group.slab)) return group;
    const all = listings.filter(({ slab }) => isSameSlab(slab, group.slab));
    const prices = all.filter(isToBuy).flatMap(({ price }) => price.cents ?? []);
    const lowestCents = prices.length === 0 ? null : Math.min(...prices);
    return { ...group, asks: { count: all.length, lowestCents } };
  });
  return { ...market, grades };
}

/** An own copy of this card in this grade. */
export interface Mine {
  id: string;
  /** null = "Ask me" */
  priceCents: number | null;
  /** Everybody can buy it, or could without the hold. Otherwise only the shop sees it, or it is coming soon. */
  isForSale: boolean;
  isComingSoon: boolean;
  isOnHold: boolean;
  /** Somebody can buy it online and get it by post. Only then it can go to a bid. */
  isSent: boolean;
  /** Where buyers find it: "at Booth 214". Undefined while the page does not know it. */
  place: string | undefined;
  /** It is for sale, and no buyer can know where. */
  isLost: boolean;
  /** So many people watch it, if they are enough to say so. */
  watchers: number | undefined;
  /** What tells it from the next one. */
  name: string;
}

interface About {
  now: number;
  payments: boolean;
}

const isSent = ({ ships }: Pick<Listing, 'ships'>, { payments }: About) => ships && payments;

/** Where buyers find an own card: "at Booth 214", "at Booth 214 from Sat, Jan 9". Undefined while they cannot know. */
function placeOfMine(listing: Listing, about: About): string | undefined {
  const booth = listing.booths.find(({ tableNumber }) => tableNumber !== null);
  if (booth?.tableNumber) {
    const { startsAt, timeZone } = booth.show;
    const isOn = Date.parse(startsAt) <= about.now;
    const table = `at ${tableText(booth.tableNumber)}`;
    return isOn ? table : `${table} from ${showDay(dateIn(timeZone, startsAt))}`;
  }
  return isSent(listing, about) ? 'online' : undefined;
}

const nameOf = (item: Item | undefined, priceCents: number | null): string =>
  copyName({
    certNumber: item?.slab?.certNumber ?? null,
    serial: item?.serial ?? null,
    priceCents,
  });

/**
 * The own copies, the cheapest first. What everybody sees comes from the list of the page, which is newer than the
 * inventory on this phone. The rest only that one knows. `isWhole`: the list has all copies, so one that is for sale by
 * the inventory and not in it is gone by now.
 */
export function mineOf(
  {
    listings,
    stock,
    slab,
    handle,
    isWhole,
  }: {
    listings: readonly Listing[];
    /** See stockOf(). */
    stock: readonly Item[];
    slab: Slab;
    /** Of the shop that somebody works for now. */
    handle: string | undefined;
    isWhole: boolean;
  },
  about: About,
): Mine[] {
  const known = new Map(stock.map((item) => [item.id, item]));
  const shown = listings.filter(
    (one) => one.seller.handle === handle && isSameSlab(one.slab, slab),
  );
  const ids = new Set(shown.map(({ id }) => id));
  const mine = shown.map((one): Mine => {
    const isComingSoon = one.visibility === 'teaser';
    const priceCents = isComingSoon ? (known.get(one.id)?.priceCents ?? null) : one.price.cents;
    const place = placeOfMine(one, about);
    return {
      id: one.id,
      priceCents,
      isForSale: !isComingSoon,
      isComingSoon,
      isOnHold: one.isOnHold,
      isSent: isSent(one, about),
      place,
      isLost: !isComingSoon && place === undefined,
      watchers: one.watchers,
      name: nameOf(known.get(one.id), priceCents),
    };
  });
  for (const item of stock) {
    if (!isSameSlab(item.slab, slab) || ids.has(item.id) || item.removal !== null) continue;
    const isShown = item.visibility !== 'private';
    if (isShown && isWhole) continue;
    mine.push({
      id: item.id,
      priceCents: item.priceCents,
      isForSale: isShown && item.visibility !== 'teaser',
      isComingSoon: item.visibility === 'teaser',
      isOnHold: item.saleState === 'reserved',
      isSent: item.visibility === 'live' && isSent(item, about),
      place: undefined,
      isLost: false, // only the list says where one is
      watchers: item.watchers,
      name: nameOf(item, item.priceCents),
    });
  }
  return mine.sort((a, b) => (a.priceCents ?? Infinity) - (b.priceCents ?? Infinity) || 0);
}

/**
 * The grade with which the page begins: the own one for which the best offer waits, or an own one, or that of the most
 * sales, or that of the most copies. `best`: that offer.
 */
export function firstGrade(
  { grades }: Pick<Market, 'grades'>,
  stock: readonly InGrade[],
  payments: boolean,
  best?: Offer,
): Slab {
  const wanted = stock.find(({ id }) => id === best?.itemId);
  const own =
    (wanted && grades.find(({ slab }) => isSameSlab(wanted.slab, slab))) ??
    grades.find(({ slab }) => stock.some((item) => isSameSlab(item.slab, slab)));
  const [most] = grades.toSorted(
    (a, b) => (payments ? b.sales.count - a.sales.count : 0) || b.asks.count - a.asks.count,
  );
  return (own ?? most)?.slab ?? null;
}

/** The one thing to do here now. */
export type Lead =
  /** Somebody waits for an answer. */
  | { what: 'accept'; offer: Offer }
  | { what: 'sell'; bid: BidForSeller }
  /** Somebody has the only one on hold. The offer is missing when it is not known who. */
  | { what: 'held'; offer: Offer | undefined }
  /** It is for sale, and nobody can know where. */
  | { what: 'booth' }
  /** It is not for sale yet. */
  | { what: 'publish'; mine: Mine }
  | { what: 'price' }
  | { what: 'list' };

/** Those for these cards that somebody can still say yes to, the best first, and of two the same the one that ends first. */
const openOf = (
  offers: readonly Offer[],
  mine: readonly { id: string }[],
  { now, payments }: About,
): Offer[] =>
  offers
    .filter(
      ({ itemId, status, expiresAt, channel }) =>
        status === 'open' &&
        Date.parse(expiresAt) > now &&
        // One that began online can only end while nobody can pay online.
        (channel === 'booth' || payments) &&
        mine.some(({ id }) => id === itemId),
    )
    .sort(
      (a, b) =>
        b.amountCents - a.amountCents || Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || 0,
    );

/** The offers that this person can say yes to now, the best first. */
export const waitingOf = (...about: Parameters<typeof openOf>): Offer[] =>
  openOf(...about).filter(({ isYourTurn }) => isYourTurn);

/** What this shop has asked a buyer for, who has not answered yet. */
export const askedOf = (...about: Parameters<typeof openOf>): Offer[] =>
  openOf(...about).filter(({ isYourTurn }) => !isYourTurn);

/** The offers that wait in the other grades, for each grade the best one and how many there are. `own`: in all grades. */
export function waitingElsewhere(
  offers: readonly Offer[],
  own: readonly InGrade[],
  slab: Slab,
  about: About,
): { slab: Slab; best: Offer; count: number }[] {
  const found: { slab: Slab; best: Offer; count: number }[] = [];
  for (const offer of waitingOf(offers, own, about)) {
    const one = own.find(({ id }) => id === offer.itemId)?.slab;
    // No page is about a slab whose grade nobody has said.
    if (one === undefined || one?.grade === null || isSameSlab(one, slab)) continue;
    const before = found.find((group) => isSameSlab(one, group.slab));
    if (before) before.count += 1;
    else
      found.push({ slab: one && { grader: one.grader, grade: one.grade }, best: offer, count: 1 });
  }
  return found;
}

/**
 * The own copy that the page asks the API about, which gives the bids for one at a time. Only one that is sent can go to a
 * bid, and none for less than the bid. So it is the dearest of those, and "Ask me" counts as the dearest. Of any other one
 * the API says why not. `mine`: the cheapest first, see mineOf().
 */
export function toAskAbout(mine: readonly Mine[]): Mine | undefined {
  const free = mine.filter(({ isForSale, isOnHold }) => isForSale && !isOnHold);
  return free.findLast(({ isSent }) => isSent) ?? free.at(-1) ?? mine[0];
}

/** The other own copies that can go to this bid, by the rules of the API. It has not been asked about them. */
export const othersFor = (
  { amountCents, items }: Pick<BidForSeller, 'amountCents' | 'items'>,
  mine: readonly Mine[],
): Mine[] =>
  mine.filter(
    ({ id, isForSale, isOnHold, isSent, priceCents }) =>
      isForSale &&
      isSent &&
      !isOnHold &&
      (priceCents === null || priceCents >= amountCents) &&
      items.every((item) => item.id !== id),
  );

/** The best offer that ends when an own card costs less than it: a buyer never pays more than the price. */
export const endedBy = (
  offers: readonly Offer[],
  itemId: string,
  cents: number | null | undefined,
): Offer | undefined =>
  offers
    .filter(
      (one) =>
        one.itemId === itemId &&
        one.status === 'open' &&
        !one.inCollection &&
        typeof cents === 'number' &&
        one.amountCents > cents,
    )
    .toSorted((a, b) => b.amountCents - a.amountCents)[0];

/** The highest bid that one of the own copies can be sold to. */
const bestBid = (bids: readonly BidForSeller[]): BidForSeller | undefined =>
  bids
    .filter(({ items }) => items.some(({ refusal }) => refusal === null))
    .toSorted((a, b) => b.amountCents - a.amountCents)[0];

/** For whom one of these cards is on hold. */
export const holderOf = (offers: readonly Offer[], ids: readonly string[]): Offer | undefined =>
  offers.find((offer) => isHolding(offer) && ids.some((id) => id === offer.itemId));

/** What leads. An offer goes before a bid that is not higher: it is as much money, and it ends. */
export function leadOf(
  {
    mine,
    offers,
    bids,
  }: { mine: readonly Mine[]; offers: readonly Offer[]; bids: readonly BidForSeller[] },
  about: About,
): Lead {
  const [offer] = waitingOf(offers, mine, about);
  const bid = about.payments ? bestBid(bids) : undefined;
  if (offer && offer.amountCents >= (bid?.amountCents ?? 0)) return { what: 'accept', offer };
  if (bid) return { what: 'sell', bid };
  const isFree = mine.filter(({ isOnHold }) => !isOnHold);
  const forSale = isFree.filter(({ isForSale }) => isForSale);
  if (forSale.length > 0) {
    return { what: forSale.every(({ isLost }) => isLost) ? 'booth' : 'price' };
  }
  const held = mine.filter(({ isOnHold }) => isOnHold);
  if (held.length > 0) {
    return {
      what: 'held',
      offer: holderOf(
        offers,
        held.map(({ id }) => id),
      ),
    };
  }
  const [hidden] = isFree;
  return hidden ? { what: 'publish', mine: hidden } : { what: 'list' };
}

/** What somebody can buy at this moment, also when its price is to be asked for. */
export const isToBuy = ({ visibility, isOnHold }: Pick<Listing, 'visibility' | 'isOnHold'>) =>
  visibility !== 'teaser' && !isOnHold;

/** One seller with all copies at one price. */
export interface Ask {
  key: string;
  handle: string;
  who: string;
  /** The booth and how many. Empty when there is nothing to say. */
  more: string;
  price: Listing['price'];
  isMine: boolean;
  isOnHold: boolean;
  /** People can pay for it online. */
  isOnline: boolean;
  ids: string[];
}

/** Where it is, in as few words as the row has room for. Empty when nobody knows. */
const shortPlace = (listing: Listing, about: About): string =>
  listing.booths.length === 0 && !isSent(listing, about) && listing.visibility !== 'next_show'
    ? ''
    : placeText(listing, about.now, about.payments);

/** "Buy from": the cheapest first, those without a price last. One that is coming soon is not for sale. */
export function asksOf(
  listings: readonly Listing[],
  slab: Slab,
  {
    own,
    shop,
    ...about
  }: About & {
    /** The handles of all shops that this person works for, and of the one that they have chosen. */
    own: readonly string[];
    shop: string | undefined;
  },
): Ask[] {
  const groups = new Map<string, Listing[]>();
  for (const listing of listings) {
    if (listing.visibility === 'teaser' || !isSameSlab(listing.slab, slab)) continue;
    const key = `${listing.seller.handle} ${priceText(listing.price)} ${listing.isOnHold}`;
    groups.set(key, [...(groups.get(key) ?? []), listing]);
  }
  const asks = [...groups].flatMap(([key, all]): Ask[] => {
    const [first] = all;
    if (first === undefined) return [];
    const { seller, price, sealedProduct } = first;
    const isMine = own.includes(seller.handle);
    const things = sealedProduct ? 'boxes' : 'cards';
    const more = [
      shortPlace(first, about),
      all.length > 1 && `${all.length} ${things}`,
      first.isOnHold && 'On hold',
    ];
    return [
      {
        key,
        handle: seller.handle,
        who: seller.handle === shop ? 'You' : seller.displayName,
        more: more.filter(Boolean).join(', '),
        price,
        isMine,
        isOnHold: first.isOnHold,
        isOnline: isSent(first, about) && price.cents !== null && !first.isOnHold,
        ids: all.map(({ id }) => id),
      },
    ];
  });
  return withHandles(asks).sort(
    (a, b) => (a.price.cents ?? Infinity) - (b.price.cents ?? Infinity) || 0,
  );
}

/** The least that somebody can buy one for now without coming to this person, for whoever thinks about a price. */
export const lowestOfOthers = (asks: readonly Ask[]): number | undefined =>
  asks.find(({ isMine, isOnHold, price }) => !isMine && !isOnHold && price.cents !== null)?.price
    .cents ?? undefined;

/** Two shops can have the same name, but never the same handle. Then it stands below the name. */
const withHandles = (asks: readonly Ask[]): Ask[] =>
  asks.map((ask) => {
    const isTwice = asks.some(({ who, handle }) => who === ask.who && handle !== ask.handle);
    return isTwice
      ? { ...ask, more: [`@${ask.handle}`, ask.more].filter(Boolean).join(', ') }
      : ask;
  });

/** The first few, and the own ones wherever they stand: their price is what this page is about. */
export const shortList = (asks: readonly Ask[], most: number): readonly Ask[] =>
  asks.filter(({ isMine }, index) => index < most || isMine);

export interface Figure {
  label: string;
  value: string;
  isBid?: boolean;
}

/** The large numbers, three at most. What is not there leaves no gap: the next one that says something takes its place. */
export function figuresOf({
  highBidCents,
  lowAskCents,
  lastSale,
  mine,
  toBuy,
  isOnlyMine,
}: {
  highBidCents: number | undefined;
  lowAskCents: number | null;
  /** Its value is empty while it is on its way. */
  lastSale: Figure | undefined;
  mine: readonly Mine[];
  /** So many can be bought now, such as 5 or 100+. */
  toBuy: string;
  isOnlyMine: boolean;
}): Figure[] {
  const forSale = mine.find(({ isForSale }) => isForSale);
  const yours = forSale && {
    label: 'Your price',
    value: forSale.priceCents === null ? 'Ask me' : money(forSale.priceCents),
  };
  const isAlone = isOnlyMine && yours !== undefined;
  const all: (Figure | undefined)[] = [
    highBidCents === undefined
      ? undefined
      : { label: 'High bid', value: money(highBidCents), isBid: true },
    isAlone
      ? yours
      : lowAskCents === null
        ? undefined
        : { label: 'Low ask', value: money(lowAskCents) },
    lastSale,
    isAlone ? undefined : yours,
    // One of one is no number.
    isAlone || toBuy === '0' || toBuy === '1' ? undefined : { label: 'For sale', value: toBuy },
  ];
  return all.filter((one) => one !== undefined).slice(0, 3);
}

/** Three of thousands stand beside each other as well, only smaller. */
export const isLong = (figures: readonly Figure[]): boolean =>
  figures.length > 2 && figures.map(({ value }) => value).join('').length > 14;

/**
 * What the copies say before there is a sale: how far the prices go, and how many there are in all grades. `figures`: what
 * the page says already. `isMore`: there are more copies than the page has.
 */
export function factsOfAsks(
  listings: readonly Listing[],
  slab: Slab,
  {
    figures,
    gradeCount,
    isMore,
    isOnlyMine = false,
  }: {
    figures: readonly Figure[];
    gradeCount: number;
    isMore: boolean;
    /** Nobody else asks anything in this grade. */
    isOnlyMine?: boolean;
  },
): (readonly [name: string, value: string])[] {
  const toBuy = listings.filter(isToBuy);
  const prices = toBuy
    .filter((one) => isSameSlab(one.slab, slab))
    .flatMap(({ price }) => price.cents ?? []);
  const highest = prices.length === 0 ? '' : money(Math.max(...prices));
  return [
    ...(highest !== '' && !isMore && !isOnlyMine && figures.every(({ value }) => value !== highest)
      ? [['Highest ask', highest] as const]
      : []),
    ...(gradeCount > 1 && toBuy.length > 0
      ? [['For sale in all grades', `${toBuy.length}${isMore ? '+' : ''}`] as const]
      : []),
  ];
}

/** +8% in 30 days */
export function moveText(changeBps: number): string {
  const percent = Math.round(Math.abs(changeBps) / 100);
  if (percent === 0) return 'The same in 30 days';
  return `${changeBps > 0 ? '+' : '\u2212'}${percent}% in 30 days`;
}

const DAY_MS = 86_400_000;
/** The sales of the last 30 days, today included, as the API counts them. `points`: of 90 days, the newest first. */
export function countSince(points: readonly Pick<Point, 'soldOn'>[], today: string): number {
  const first = new Date(Date.parse(today) - 29 * DAY_MS).toISOString().slice(0, 10);
  return points.filter(({ soldOn }) => soldOn >= first).length;
}

export const slabName = (slab: Slab): string => gradeText(slab) ?? 'Raw';
