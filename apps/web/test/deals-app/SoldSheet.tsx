'use client';
import { useAnswer } from '../../src/api/use-answer.ts';
import { useSend } from '../../src/api/use-send.ts';
import { Button } from '../../src/parts/Button.tsx';
import { Refused } from '../../src/parts/Refused.tsx';
import { Sheet } from '../../src/parts/Sheet.tsx';
import type { SoldSheet as Real } from '../../src/screens/stock/SoldSheet.tsx';
import { money } from '../../src/text/money.ts';

/** In place of the sheet of the inventory: sells without the queue, for the amount of the offer. */
export const SoldSheet: typeof Real = ({ sold, offer, isOpen, onClose }) => {
  const sell = useSend('POST /v1/items/{itemId}/mark-sold');
  // As the real one: it belongs to this shop, or nobody finds it there.
  const { data } = useAnswer(
    'GET /v1/deals',
    isOpen ? { query: { tab: 'pending', as: 'seller', sellerId: sold.sellerId } } : 'skip',
  );
  const isHere = data?.deals.some(({ id }) => id === offer?.id) ?? false;
  const cents = offer?.amountCents ?? 0;
  const itemId = 'itemId' in sold.item ? sold.item.itemId : '';
  return (
    <Sheet title="Sold" isOpen={isOpen} onClose={onClose}>
      <p>
        {offer?.other.displayName}, you ask {money(sold.priceCents ?? 0)}
      </p>
      <Refused by={sell} />
      <Button
        kind="main"
        isBusy={sell.isSending}
        isDisabled={!isHere}
        onTap={async () => {
          const { error } = await sell.send({
            path: { itemId },
            body: {
              clientId: sell.clientId,
              priceCents: cents,
              showId: null,
              ...(offer && { offerId: offer.id }),
            },
          });
          if (error === undefined) onClose();
        }}
      >
        Yes, sold for {money(cents)}
      </Button>
    </Sheet>
  );
};
