'use client';
import { useState } from 'react';

import { useAnswer } from '../../src/api/use-answer.ts';
import { useSend } from '../../src/api/use-send.ts';
import { Button } from '../../src/parts/Button.tsx';
import { MoneyField } from '../../src/parts/Field.tsx';
import { Refused } from '../../src/parts/Refused.tsx';
import { Sheet } from '../../src/parts/Sheet.tsx';
import type { SoldSheet as Real } from '../../src/screens/stock/SoldSheet.tsx';
import { money } from '../../src/text/money.ts';

/** In place of the sheet of the inventory: sells without the queue. */
export const SoldSheet: typeof Real = ({ isOpen, onClose, ...form }) => (
  <Sheet title="Sold" isOpen={isOpen} onClose={onClose}>
    <SoldForm {...form} onClose={onClose} />
  </Sheet>
);

function SoldForm({ sold, offer, onClose }: Omit<Parameters<typeof Real>[0], 'isOpen'>) {
  const [cents, setCents] = useState<number | null | undefined>(offer?.amountCents ?? null);
  const sell = useSend('POST /v1/items/{itemId}/mark-sold');
  const itemId = 'itemId' in sold.item ? sold.item.itemId : '';
  // As the real one: with the id of another shop nobody sells it.
  const item = useAnswer('GET /v1/items/{itemId}', { path: { itemId } }).data;
  async function send() {
    if (typeof cents !== 'number') return;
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
  }
  return (
    <>
      <p>
        {offer?.other.displayName}, you ask {money(sold.priceCents ?? 0)}
      </p>
      <MoneyField label="Sold for" cents={cents} onCents={setCents} />
      <Refused by={sell} />
      <Button
        kind="main"
        isBusy={sell.isSending}
        isDisabled={item?.sellerId !== sold.sellerId}
        onTap={send}
      >
        Yes, sold{typeof cents === 'number' && ` for ${money(cents)}`}
      </Button>
    </>
  );
}
