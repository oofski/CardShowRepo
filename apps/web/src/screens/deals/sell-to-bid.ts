import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import { loadChanged } from '../../api/queries.ts';
import type { BidForSeller } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { toast } from '../../parts/toast.tsx';
import { go } from '../../router.tsx';
import { copyName } from '../../text/copy-name.ts';
import { money } from '../../text/money.ts';

/** `others`: own ones that can go to the bid too, and that the API was not asked about. */
type Sell = (bid: BidForSeller, others?: readonly { id: string; name: string }[]) => Promise<void>;

/** Sells a card to somebody who has bid for one like it. It asks first: the money goes over at once. */
export function useSellToBid() {
  const accept = useSend('POST /v1/bids/{bidId}/accept', {
    refresh: [...ABOUT_SALES, 'GET /v1/items'],
  });
  const [tapped, setTapped] = useState<BidForSeller>();
  const isHere = useIsHere();
  const queries = useQueryClient();
  const sell: Sell = async (bid, others = []) => {
    // What the API has said about this bid is newer than what a page knows about the cards.
    const free = bid.items.filter(({ refusal }) => refusal === null);
    const copies = [...free.map((one) => ({ id: one.id, name: copyName(one) })), ...others];
    if (copies.length === 0) {
      toast('None of your cards can go to this bid now.');
      return loadChanged(queries, ABOUT_SALES);
    }
    const itemId =
      copies.length > 1
        ? await choose({
            title: 'Which one do you sell?',
            options: copies.map(({ id, name }) => ({ value: id, label: name })),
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
