import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { money } from '../../text/money.ts';
import { dateIn, showDay, timeText } from '../../text/times.ts';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Offer = Answer<'GET /v1/deals'>['deals'][number];

const isOver = (time: string) => Date.parse(time) <= now();

/** Whether the show of a table is on now. */
export const isOn = ({ show }: { show: { startsAt: string; endsAt: string } }): boolean =>
  isOver(show.startsAt) && !isOver(show.endsAt);

/** Why nobody can make an offer for this card now, in words for the page. Undefined when they can. */
export function offerNote(
  { price, isOnHold, booths, ships }: Pick<Listing, 'price' | 'isOnHold' | 'booths' | 'ships'>,
  payments: boolean,
  isFollowed = false,
): string | undefined {
  if (price.state === 'coming_soon') {
    // Whoever has followed it since it was for sale hears nothing, and the app does not know who that is.
    return isFollowed ? 'Not for sale yet.' : 'Not for sale yet. Follow it, and we tell you.';
  }
  if (isOnHold) return 'On hold for somebody else. Follow it, and look again.';
  if ((ships && payments) || booths.some(isOn)) return undefined;
  const [next] = booths;
  if (next === undefined) return 'Offers start when it is at a show.';
  const { startsAt, timeZone } = next.show;
  return `Offers start when the show opens: ${showDay(dateIn(timeZone, startsAt))}`;
}

/** Until when it stands. null = until it is paid. */
const endOf = ({ hold, expiresAt }: Offer) => (hold === null ? expiresAt : hold.expiresAt);

/** What this person has offered for a card, as long as it can still come to something. */
export function ownOffer(offers: readonly Offer[], itemId: string): Offer | undefined {
  return offers.find((offer) => {
    const end = endOf(offer);
    return offer.itemId === itemId && (end === null || !isOver(end));
  });
}

/** Your offer: $380, until 2:47 PM */
export function ownOfferText(offer: Offer): string {
  const end = endOf(offer);
  const until = end === null ? '' : ` until ${timeText(end)}`;
  if (offer.status === 'accepted') return `It is yours${until}`;
  const amount = money(offer.amountCents);
  return `${offer.isYourTurn ? 'The seller asks' : 'Your offer:'} ${amount},${until}`;
}
