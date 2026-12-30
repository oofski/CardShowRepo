import { useState } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import type { BidForSeller } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';

/** `copies`: the own ones that can go to the bid, and what tells one from the next. */
type Sell = (bid: BidForSeller, copies: readonly { id: string; label: string }[]) => Promise<void>;

/** Sells a card to somebody who has bid for one like it. It asks first: the money goes over at once. */
export function useSellToBid() {
  const accept = useSend('POST /v1/bids/{bidId}/accept', {
    refresh: [...ABOUT_SALES, 'GET /v1/items'],
  });
  const [tapped, setTapped] = useState<BidForSeller>();
  const isHere = useIsHere();
  const sell: Sell = async (bid, copies) => {
    const itemId =
      copies.length > 1
        ? await choose({
            title: 'Which one do you sell?',
            options: copies.map(({ id, label }) => ({ value: id, label })),
          })
        : copies[0]?.id;
    if (itemId === undefined) return;
    const amount = money(bid.amountCents);
    const isSure = await ask({
      title: `Sell for ${amount}?`,
      text:
        'You see who it is, and the card is theirs once it is paid. You pay for shipping. If you do not sell it to ' +
        'them, it counts against you. When that happens too often, you cannot take bids for a while.',
      yes: `Sell for ${amount}`,
      no: 'Not now',
    });
    if (!isSure) return;
    setTapped(bid);
    const { answer } = await accept.send({ path: { bidId: bid.id }, body: { itemId } });
    if (answer !== undefined && isHere.current) {
      go(answer.sale ? `/deals/sales/${answer.sale.id}` : `/deals/offers/${answer.id}`);
    }
  };
  /** `tapped`: the one that `accept` is about. */
  return { sell, accept, tapped };
}
