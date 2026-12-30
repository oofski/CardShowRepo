'use client';
import type { BidForSeller } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { money } from '../../text/money.ts';
import { useSellToBid } from '../deals/sell-to-bid.ts';
import { type Mine, othersFor } from '../market/rules.ts';

interface SellForBidProps {
  bid: BidForSeller;
  /** Every own copy of this card in this grade. */
  mine: readonly Mine[];
  name: string;
}

/** Only while people can pay online. The question before it is the one of the page of a card. */
export function SellForBid({ bid, mine, name }: SellForBidProps) {
  const { sell, accept } = useSellToBid();
  return (
    <>
      <Button
        isBusy={accept.isSending}
        onTap={() => sell(bid, othersFor(bid, mine))}
        needsConnection
      >
        Sell for {money(bid.amountCents)}
        <span className="sr">, {name}</span>
      </Button>
      <Refused by={accept} />
    </>
  );
}
