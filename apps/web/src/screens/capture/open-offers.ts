import { useState } from 'react';

import { useIsHere } from '../../here.ts';
import { askPending, type Item } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';
import { useServices } from '../../services.tsx';
import { cardName } from '../../text/card-name.ts';
import { isSeenThere } from '../stock/stock.ts';
import { LOOK_MS, within } from '../../within.ts';

type Shown = Pick<Item, 'visibility' | 'ships' | 'inCollection'>;

/**
 * An offer ends for good when its buyer cannot get the card any more in the way that they have asked for. So the seller
 * reads that before a card is taken down or sold in another way. One for a card that is only shown in the collection ends
 * when that is put up for sale or taken out.
 */
export function useOpenOffers() {
  const { call } = useServices();
  const isHere = useIsHere();
  const [isLooking, setLooking] = useState(false);

  /** false: they leave it as it is, or have left the page before there was a question. */
  async function mayEnd(item: Item, next: Partial<Shown>, yes: string): Promise<boolean> {
    const { id, sellerId, visibility, ships, inCollection } = item;
    // Nobody can make one.
    if (visibility === 'teaser' || (visibility === 'private' && !isSeenThere(item))) return true;
    const after: Shown = { visibility, ships, inCollection, ...next };
    const isOnlyShown = after.visibility === 'private' && after.inCollection;
    const isSeen = after.visibility === 'live' || after.visibility === 'next_show';
    const isOnline = after.visibility === 'live' && after.ships;
    setLooking(true);
    const offers = await within(LOOK_MS, askPending(call, sellerId))
      .catch(() => undefined)
      .finally(() => setLooking(false));
    const over = offers?.filter(
      ({ itemId, status, channel, inCollection: isForShown }) =>
        itemId === id &&
        status === 'open' &&
        !(isForShown ? isOnlyShown : channel === 'online' ? isOnline : isSeen),
    );
    if (over?.length === 0) return true;
    if (!isHere.current) return false;
    if (navigator.onLine === false) return true; // the change does not go out either, and says why
    const title =
      over === undefined
        ? 'If somebody has an open offer, it ends.'
        : `${over.length === 1 ? '1 person has' : `${over.length} people have`} an open offer. It ends for them.`;
    return ask({ title, text: cardName(item).line1, yes, no: 'Leave it' });
  }
  return { mayEnd, isLooking };
}
