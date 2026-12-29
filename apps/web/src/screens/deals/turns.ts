import type { Offer, Sale } from '../../api/schema.ts';

export type Deal = { offer: Offer } | { sale: Sale };

/** The buyer has to come to the table and pay, or to pay with another card. The API counts neither as a turn. */
const isToPay = ({ you, channel, hold, sale }: Offer): boolean =>
  you === 'buyer' &&
  (sale === null ? channel === 'booth' && hold?.isActive === true : sale.problem !== null);

/** The two have agreed on a card that was only shown, and now arrange how to pay and hand it over. */
const isToArrange = ({ inCollection, hold }: Offer): boolean =>
  inCollection && hold?.isActive === true;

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
  const isYours = (deal: Deal) =>
    'sale' in deal
      ? deal.sale.isYourTurn
      : deal.offer.isYourTurn || isToPay(deal.offer) || isToArrange(deal.offer);
  const timeOf = (deal: Deal) => Date.parse(endOf(deal) ?? '') || Infinity;
  return {
    yours: deals.filter(isYours).sort((a, b) => Math.sign(timeOf(a) - timeOf(b)) || 0),
    theirs: deals.filter((deal) => !isYours(deal)),
  };
}
