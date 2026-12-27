'use client';
import type { Offer } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { amountText, totalOf } from '../../text/states.ts';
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

function AcceptForm({ offer, onClose }: Pick<AcceptSheetProps, 'offer' | 'onClose'>) {
  const paying = usePaying('now');
  const { card } = paying;
  const accept = useSend('POST /v1/offers/{offerId}/accept', {
    refresh: ['GET /v1/offers/{offerId}', 'GET /v1/deals'],
  });
  const total = money(totalOf(offer));

  async function send() {
    if (card === undefined) return;
    const { answer } = await accept.send({
      path: { offerId: offer.id },
      body: { paymentMethodId: card.id },
    });
    if (answer?.sale) go(`/deals/sales/${answer.sale.id}`);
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
      <Refused by={accept} onAgain={send} />
      <Button
        kind="main"
        isBusy={accept.isSending}
        isDisabled={!paying.isReady || !offer.isYourTurn}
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
