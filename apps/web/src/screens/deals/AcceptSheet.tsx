'use client';
import { useState } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import type { Offer } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { amountText, totalOf } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';
import { JUST_OVER } from './answers.ts';
import { payCardText, Paying, usePaying } from './paying.tsx';

interface AcceptSheetProps {
  offer: Offer;
  isOpen: boolean;
  onClose: () => void;
}

/** A buyer says yes to what the seller asks online. That charges their card at once, so it is said before. */
export function AcceptSheet({ offer, isOpen, onClose }: AcceptSheetProps) {
  return (
    <Sheet title="Buy it" isOpen={isOpen} onClose={onClose}>
      <AcceptForm offer={offer} onClose={onClose} />
    </Sheet>
  );
}

function AcceptForm({ offer: latest, onClose }: Pick<AcceptSheetProps, 'offer' | 'onClose'>) {
  // The two can bargain on with another phone. What this buys stays the same, so nobody pays more than they have read.
  const [offer] = useState(latest);
  const isHere = useIsHere();
  const paying = usePaying('now');
  const { card } = paying;
  const accept = useSend('POST /v1/offers/{offerId}/accept', { refresh: ABOUT_SALES });
  const isRefused = JUST_OVER.has(accept.error?.code ?? '');
  const isOver = isRefused || latest.id !== offer.id || !latest.isYourTurn;
  const total = money(totalOf(offer));

  async function send() {
    if (card === undefined) return;
    const { answer } = await accept.send({
      path: { offerId: offer.id },
      body: { paymentMethodId: card.id },
    });
    if (answer?.sale && isHere.current) go(`/deals/sales/${answer.sale.id}`);
  }
  return (
    <div className="stack">
      <p>
        <b>{offer.title}</b>
        <br />
        {amountText(offer)}
      </p>
      <Paying by={paying} />
      {card && (
        <p>
          Your {payCardText(card)} is charged <b>{total}</b> now.
        </p>
      )}
      {isOver && !accept.isSending && (
        <Note kind="warn" text="This offer has changed. Close this and look at it again." />
      )}
      {!isRefused && <Refused by={accept} onAgain={send} />}
      <Button
        kind="main"
        isBusy={accept.isSending}
        isDisabled={!paying.isReady || isOver}
        onTap={send}
        needsConnection
      >
        Buy it for {total}
      </Button>
      <Button kind="second" onTap={onClose}>
        Not now
      </Button>
    </div>
  );
}
