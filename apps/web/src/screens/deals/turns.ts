import type { Offer, Sale, Waiting } from '../../api/schema.ts';

export type Deal = { offer: Offer } | { sale: Sale };

/** The buyer has to come to the table and pay, or to pay with another card. The API counts neither as a turn. */
const isToPay = ({ you, channel, hold, sale }: Offer): boolean =>
  you === 'buyer' &&
  (sale === null ? channel === 'booth' && hold?.isActive === true : sale.problem !== null);

/** The two have agreed on a card that was only shown, and now arrange how to pay and hand it over. */
const isToArrange = ({ inCollection, hold }: Offer): boolean =>
  inCollection && hold?.isActive === true;

/** The API counts only the turns of an offer that is open. */
const isYours = (offer: Offer): boolean => offer.isYourTurn || isToPay(offer) || isToArrange(offer);

/** Whether it holds its card now. */
export const isHolding = ({ hold }: Offer): boolean => hold?.isActive === true;

/** Whether somebody can still say yes to it, whoever's turn it is. */
export const canSayYes = (
  { status, expiresAt, channel }: Offer,
  { now, payments }: { now: number; payments: boolean },
): boolean =>
  status === 'open' &&
  Date.parse(expiresAt) > now &&
  // One that began online can only end while nobody can pay online.
  (channel === 'booth' || payments);

/** When it ends by itself. null = never, or it is over: a hold keeps its time also when it has ended before. */
export function endOf(deal: Deal): string | null {
  if ('sale' in deal) return deal.sale.dueAt;
  const { status, expiresAt, hold, sale } = deal.offer;
  if (status === 'open') return expiresAt;
  if (sale !== null) return sale.payBy;
  return hold?.isActive ? hold.expiresAt : null;
}

/** What waits for this person, with what ends first at the top, and then the rest as it came. */
export function sortDeals(
  offers: readonly Offer[],
  sales: readonly Sale[],
): { yours: Deal[]; theirs: Deal[] } {
  const deals: Deal[] = [...offers.map((offer) => ({ offer })), ...sales.map((sale) => ({ sale }))];
  const isTurn = (deal: Deal) => ('sale' in deal ? deal.sale.isYourTurn : isYours(deal.offer));
  const timeOf = (deal: Deal) => Date.parse(endOf(deal) ?? '') || Infinity;
  return {
    yours: deals.filter(isTurn).sort((a, b) => Math.sign(timeOf(a) - timeOf(b)) || 0),
    theirs: deals.filter((deal) => !isTurn(deal)),
  };
}

/**
 * What waits for somebody, right after they have answered one of these offers. The list itself is on its way by then, and in
 * a full hall it can need a while. `answer`: what the API has said to it, which is a new offer after another price.
 */
export function withAnswer(known: Waiting, offerId: string, answer: Offer): Waiting {
  const offers = known.offers.filter(({ id }) => id !== offerId);
  if (offers.length === known.offers.length) return known;
  if (isYours(answer)) return { ...known, offers: [...offers, answer] };
  const { count, theirs } = known;
  const isAsked = answer.status === 'open';
  return {
    ...known,
    count: count - 1,
    offers,
    theirs: isAsked ? { count: theirs.count + 1, offers: [...theirs.offers, answer] } : theirs,
  };
}

/**
 * The same for the offers to a shop. Accepted, it holds the card and stays in the list, and another price takes its place.
 * What came to nothing is gone.
 */
export function withReplaced(
  offers: readonly Offer[],
  offerId: string,
  answer: Offer,
): readonly Offer[] {
  const isPending = answer.status === 'open' || isHolding(answer);
  return offers.flatMap((offer) => (offer.id !== offerId ? [offer] : isPending ? [answer] : []));
}
