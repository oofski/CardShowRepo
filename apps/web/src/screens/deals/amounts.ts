import type { Offer, Sale } from '../../api/schema.ts';
import { money } from '../../text/money.ts';
import { totalOf } from '../../text/states.ts';

/** The words are the titles of the pages that open. */
const bought = (you: Offer['you'], cents: number): string =>
  `${you === 'buyer' ? 'Purchase' : 'Sale'} · ${money(cents)}`;

/** An offer that was paid online opens the page of its sale. At a table people can agree on something else. */
export const isBought = ({ channel, sale }: Offer): boolean =>
  channel === 'online' && sale !== null;

/** What a row begins with: Offer · $385. */
export const amountOfOffer = (offer: Offer): string =>
  isBought(offer)
    ? bought(offer.you, offer.you === 'buyer' ? totalOf(offer) : offer.amountCents)
    : `Offer · ${money(offer.amountCents)}`;

/** A buyer compares it with their bank, so with the shipping that they paid. */
export const amountOfSale = ({
  you,
  chargedCents,
  priceCents,
}: Pick<Sale, 'you' | 'chargedCents' | 'priceCents'>): string =>
  bought(you, you === 'buyer' ? chargedCents : priceCents);
