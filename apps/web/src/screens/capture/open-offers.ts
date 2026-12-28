import { useState } from 'react';

import { useIsHere } from '../../here.ts';
import { askPending, type Item } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';
import { useServices } from '../../services.tsx';
import { cardName } from '../../text/card-name.ts';
import { LOOK_MS, within } from '../../within.ts';

type Shown = Pick<Item, 'visibility' | 'ships'>;

/**
 * An offer ends for good when its buyer cannot get the card any more in the way that they have asked for. So the seller
 * reads that before a card is taken down or sold in another way.
 */
export function useOpenOffers() {
  const { call } = useServices();
  const isHere = useIsHere();
  const [isLooking, setLooking] = useState(false);

  /** false: they leave it as it is, or have left the page before there was a question. */
  async function mayEnd(item: Item, next: Partial<Shown>, yes: string): Promise<boolean> {
    const { id, sellerId, visibility, ships } = item;
    if (visibility === 'private' || visibility === 'teaser') return true; // nobody can make one
    const after: Shown = { visibility, ships, ...next };
    const isSeen = after.visibility === 'live' || after.visibility === 'next_show';
    const isOnline = after.visibility === 'live' && after.ships;
    setLooking(true);
    const offers = await within(LOOK_MS, askPending(call, sellerId))
      .catch(() => undefined)
      .finally(() => setLooking(false));
    const over = offers?.filter(
      ({ itemId, status, channel }) =>
        itemId === id && status === 'open' && !(channel === 'online' ? isOnline : isSeen),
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
