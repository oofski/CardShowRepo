import type { Offer, Settings, Show } from '../../api/schema.ts';
import { money } from '../../text/money.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { tableText } from '../../text/place.ts';
import { amountText, spanText } from '../../text/states.ts';
import { showNameOf } from '../home/show-now.ts';

/**
 * What a yes does, before anybody says it. `here`: the show where this phone is, for a buyer. A buyer who pays with their yes
 * reads it in the sheet with the payment card.
 */
export function whatFollows(
  offer: Offer,
  times: Settings['times'] | undefined,
  here?: Pick<Show, 'id' | 'isOn'>,
): string {
  const { you, other, channel, inCollection, booth, youGetCents } = offer;
  const { displayName } = other;
  if (inCollection) {
    const held =
      you === 'buyer' ? `${displayName} holds it for you` : `It is on hold for ${displayName}`;
    return `${held} for ${spanText(times?.collectionHoldMinutes)}. The two of you then arrange yourselves how to pay and hand it over: ${NO_MONEY_HERE}`;
  }
  const span = spanText(times?.boothHoldMinutes);
  if (you === 'buyer') {
    const number = booth?.tableNumber ? tableText(booth.tableNumber) : 'their booth';
    const place = [number, booth && showNameOf(booth, here)].filter(Boolean).join(', ');
    return `${displayName} holds it for you for ${span}. You pay at ${place}.`;
  }
  if (channel === 'booth') {
    return `The card is held for ${displayName} for ${span}. They pay at your booth. Other offers for it end.`;
  }
  const gets =
    youGetCents === null ? '' : ` You get ${money(youGetCents)} after fees, before the postage.`;
  return `${displayName} pays ${amountText(offer)} at once, and you send the card.${gets}`;
}
