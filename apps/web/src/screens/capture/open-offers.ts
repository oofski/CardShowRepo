import type { Call } from '../../api/call.ts';
import { askPending, type Item } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';

type Shown = Pick<Item, 'visibility' | 'ships'>;

/**
 * An offer ends for good when its buyer cannot get the card any more in the way that they have asked for. So the seller
 * reads that before a card is taken down or sold in another way. false: they leave it as it is.
 */
export async function mayEndOffers(
  call: Call,
  { id, sellerId, visibility, ships }: Item,
  next: Partial<Shown>,
  yes: string,
): Promise<boolean> {
  if (visibility === 'private' || visibility === 'teaser') return true; // nobody can make one
  const after: Shown = { visibility, ships, ...next };
  const isSeen = after.visibility === 'live' || after.visibility === 'next_show';
  const isOnline = after.visibility === 'live' && after.ships;
  const offers = await askPending(call, sellerId).catch(() => undefined);
  const over = offers?.filter(
    ({ itemId, status, channel }) =>
      itemId === id && status === 'open' && !(channel === 'online' ? isOnline : isSeen),
  );
  if (over?.length === 0) return true;
  const title =
    over === undefined
      ? 'If somebody has an open offer, it ends.'
      : `${over.length === 1 ? '1 person has' : `${over.length} people have`} an open offer. It ends for them.`;
  return ask({ title, yes, no: 'Leave it' });
}
