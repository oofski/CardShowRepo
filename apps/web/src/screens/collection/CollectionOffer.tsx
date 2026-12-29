'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { Button } from '../../parts/Button.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { useSettings } from '../../person.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { spanText } from '../../text/states.ts';
import { tellSent, useSendTyped } from '../deals/send-typed.ts';

interface CollectionOfferProps {
  itemId: string;
  /** The owner of the card. */
  name: string;
  /** From before the person had to sign in, see takeWish(). */
  amountCents: number | undefined;
  isOpen: boolean;
  onClose: () => void;
}

/** Makes an offer for a card that its owner only shows, and opens its page afterwards. For one with a price see OfferSheet. */
export function CollectionOffer({ isOpen, onClose, ...form }: CollectionOfferProps) {
  return (
    <Sheet title="Send a private offer" isOpen={isOpen} onClose={onClose}>
      <OfferForm {...form} />
    </Sheet>
  );
}

const FORM = 'collection-offer';

function OfferForm({
  itemId,
  name,
  amountCents,
}: Pick<CollectionOfferProps, 'itemId' | 'name' | 'amountCents'>) {
  const times = useSettings()?.times;
  const [cents, setCents] = useState<number | null | undefined>(amountCents ?? null);
  // The collection too: when it is refused, the card takes no offers any more, and its page has to say so.
  const offer = useSend('POST /v1/items/{itemId}/offers', {
    refresh: ['GET /v1/deals', 'GET /v1/collections/{handle}'],
  });
  const isHere = useIsHere();
  const sendTyped = useSendTyped();

  async function send() {
    if (typeof cents !== 'number') return;
    await sendTyped({ what: 'offer', itemId, amountCents: cents }, () => sendNow(cents));
  }
  async function sendNow(amount: number) {
    const terms = { channel: 'booth', inCollection: true, amountCents: amount } as const;
    const sent = await offer.send({
      path: { itemId },
      body: { clientId: offer.clientId, ...terms },
    });
    if (sent.answer === undefined) return sent;
    tellSent(sent.answer, 'Offer sent.', 'Your offer');
    if (isHere.current) go(`/deals/offers/${sent.answer.id}`);
    return sent;
  }
  return (
    <div className="stack">
      <Form id={FORM} onSend={send} error={offer.error}>
        <MoneyField
          label="Your offer"
          isRequired
          cents={cents}
          onCents={setCents}
          problem={problemsOf(offer.error)('/amountCents')}
        />
      </Form>
      <p className="muted">
        Only {name} sees your offer. They have {spanText(times?.collectionOfferMinutes)} to answer,
        and nothing is held until they say yes.
      </p>
      <p>
        When they say yes, the card is held for you for {spanText(times?.collectionHoldMinutes)}.
        The two of you then arrange yourselves how you pay and how you get it: {NO_MONEY_HERE}
      </p>
      <Refused by={offer} onAgain={send} />
      {offer.error?.code === 'offer_open' && <Button href="/deals">My offers</Button>}
      <Button kind="main" isSubmit={FORM} isBusy={offer.isSending} needsConnection>
        Send offer{typeof cents === 'number' && `: ${money(cents)}`}
      </Button>
    </div>
  );
}
