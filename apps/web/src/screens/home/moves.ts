import type { Answer } from '../../api/call.ts';
import type { FollowedMarket, Listing } from '../../api/schema.ts';
import { cardName, copyName, type Nameable } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { addressWith } from '../browse/filters.ts';

export type Watched = Answer<'GET /v1/follows'>['follows'][number];

export interface Move {
  /** Cheaper is good news for a buyer, so it is green. */
  kind: 'down' | 'up' | 'same' | 'held' | 'taken';
  text: string;
}

/**
 * What has become of the price of this one copy since somebody began to watch it. Undefined when it has no price, or nobody
 * knows what it was: then we say nothing.
 *
 * @param isTheirs it is on hold for this person
 */
export function moveOf(
  { firstPriceCents: was, listing }: Pick<Watched, 'firstPriceCents' | 'listing'>,
  isTheirs = false,
): Move | undefined {
  if (isTheirs) return { kind: 'held', text: 'On hold for you' };
  if (listing === null) return undefined;
  if (listing.isOnHold) return { kind: 'taken', text: 'On hold' };
  const { state, cents } = listing.price;
  if (state !== 'amount' || cents === null || was === null) return undefined;
  if (cents === was) return { kind: 'same', text: 'Same price' };
  return cents < was
    ? { kind: 'down', text: `Down from ${money(was)}` }
    : { kind: 'up', text: `Up from ${money(was)}` };
}

/** 3 from $42. Without a slab nobody knows in which condition the others are, so there it is only how many. */
export const copiesText = ({ copies, lowestCents }: FollowedMarket): string =>
  lowestCents === null ? String(copies) : `${copies} from ${money(lowestCents)}`;

/** "3 for sale from $42, high bid $37": the market of a card in one line. Empty when there is nothing to say. */
export function marketText(market: FollowedMarket | null | undefined, payments: boolean): string {
  if (!market) return '';
  const { copies, lowestCents, highestBidCents } = market;
  const from = lowestCents === null ? '' : ` from ${money(lowestCents)}`;
  return [
    copies > 0 && `${copies} for sale${from}`,
    payments && highestBidCents !== null && `high bid ${money(highestBidCents)}`,
  ]
    .filter(Boolean)
    .join(', ')
    .replace(/^h/, 'H');
}

/** What stands large where a photo is missing: the number of the card, or the year of its set. */
export function numberOf({ card, sealedProduct }: Nameable): string | undefined {
  if (card) return card.cardNumber ? `#${card.cardNumber}` : card.year;
  return sealedProduct?.year;
}

/** The address of all copies like this one. A box has no grades. */
export const copiesHref = ({ card, sealedProduct, slab }: Listing): string =>
  sealedProduct === null
    ? addressWith(
        `/cards/${card?.id}`,
        slab ? { grader: slab.grader, grade: slab.grade ?? undefined } : { raw: 'true' },
      )
    : `/boxes/${sealedProduct.id}`;

/** 2023 Donruss Optic Preview #311 Pink, PSA 10. The grade never breaks: "PSA" alone at the end of a line says nothing. */
export const aboutText = (item: Nameable): string => {
  const { line2, line3 } = cardName(item);
  const words = [line2, line3].filter(Boolean).join(' ');
  return `${words}, ${copyName(item).replaceAll(' ', '\u00a0')}`;
};

/** Two copies of the same card in the same grade. For a list that leaves out what somebody watches already. */
export const isSameCopy = (a: Listing, b: Listing): boolean =>
  a.card !== null &&
  a.card.id === b.card?.id &&
  a.slab?.grader === b.slab?.grader &&
  a.slab?.grade === b.slab?.grade;
