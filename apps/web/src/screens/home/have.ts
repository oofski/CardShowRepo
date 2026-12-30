import type { Answer } from '../../api/call.ts';
import type { BidForSeller, Offer } from '../../api/schema.ts';
import type { Item } from '../../offline/copy.ts';
import { askingPrice } from '../../parts/Price.tsx';
import { leadOf, type Mine, mineOf, stockOf } from '../market/rules.ts';

// "You have what people want", worked out of the list of what people want and the own cards on this phone.

interface About {
  now: number;
  payments: boolean;
}

export type Wanted = Answer<'GET /v1/cards/wanted'>['cards'][number];

/** A card that many people look for, and that this shop has in this grade. */
export interface Have {
  wanted: Wanted;
  /** Every own copy, the cheapest first. */
  mine: readonly Mine[];
  /** The one to show: what somebody can buy goes first. */
  item: Item;
  /** What the shop asks at least. Undefined while nobody can buy one. */
  price: ReturnType<typeof askingPrice> | undefined;
}

/** What most people want first. The API has each card once in a list, and two lists can have the same one. */
export function haveOf(wanted: readonly Wanted[], items: readonly Item[], about: About): Have[] {
  const found = new Map<string, Have>();
  for (const one of wanted) {
    const { card, sealedProduct, slab } = one.listing;
    if (card === null || found.has(card.id)) continue;
    const stock = stockOf(items, { card, sealedProduct });
    if (stock.length === 0) continue;
    const grade = slab?.grade ? { grader: slab.grader, grade: slab.grade } : null;
    const copies = { listings: [], stock, slab: grade, handle: undefined, isWhole: false };
    const mine = mineOf(copies, about);
    const first = mine.find((copy) => copy.isForSale) ?? mine[0];
    const item = stock.find(({ id }) => id === first?.id);
    if (first === undefined || item === undefined) continue;
    const price = first.isForSale ? askingPrice(first.priceCents) : undefined;
    found.set(card.id, { wanted: one, mine, item, price });
  }
  return [...found.values()].sort((a, b) => b.wanted.wantedBy - a.wanted.wantedBy);
}

/** Where a wanted card leads. An offer that waits and a bid are worth more than a look at the market. */
export type HaveLead =
  | { what: 'accept'; offer: Offer }
  | { what: 'sell'; bid: BidForSeller }
  | { what: 'market' };

/** The same rule as on the page of the card. `bids`: for everything that the shop has, also for other cards. */
export function leadFor(
  { mine }: Pick<Have, 'mine'>,
  offers: readonly Offer[],
  bids: readonly BidForSeller[],
  about: About,
): HaveLead {
  // Otherwise the highest bid of all would stand at each of the cards.
  const forThis = bids.filter(({ items }) =>
    items.some(({ id }) => mine.some((one) => one.id === id)),
  );
  const lead = leadOf({ mine, offers, bids: forThis }, about);
  return lead.what === 'accept' || lead.what === 'sell' ? lead : { what: 'market' };
}
