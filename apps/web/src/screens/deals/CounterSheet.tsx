'use client';
import { useState } from 'react';

import type { Offer } from '../../api/schema.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { useSettings } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { spanText } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';
import { JUST_OVER, usePutAnswer } from './answers.ts';
import { payCardText, Paying, usePaying } from './paying.tsx';
import { tellSent } from './send-typed.ts';
import { chargeOf, readTerms, ShippingTerms, termsOf } from './Terms.tsx';

interface CounterSheetProps {
  /** The one that is answered, as it is now. */
  offer: Offer;
  /** What the card costs, when that is known. */
  priceCents: number | null;
  isOpen: boolean;
  onClose: () => void;
}

/** Answers an offer with another price. */
export function CounterSheet({ isOpen, onClose, ...form }: CounterSheetProps) {
  return (
    <Sheet title="Another price" isOpen={isOpen} onClose={onClose}>
      <CounterForm {...form} onDone={onClose} />
    </Sheet>
  );
}

const FORM = 'counter';

function CounterForm({
  offer,
  priceCents,
  onDone,
}: Pick<CounterSheetProps, 'offer' | 'priceCents'> & { onDone: () => void }) {
  // The other side can answer again meanwhile. What this answers stays the same, so nobody accepts something new.
  const [answered] = useState(offer);
  const times = useSettings()?.times;
  const { you, channel, inCollection } = offer;
  const isBuyer = you === 'buyer';
  const isOnline = channel === 'online';
  const [cents, setCents] = useState<number | null | undefined>(null);
  const [terms, setTerms] = useState(() => termsOf(offer));
  const paying = usePaying(isOnline && isBuyer ? 'now' : 'skip');
  const counter = useSend('POST /v1/offers/{offerId}/counter', {
    refresh: ['GET /v1/offers/{offerId}', 'GET /v1/deals'],
  });
  const problems = problemsOf(counter.error);
  const isRefused = JUST_OVER.has(counter.error?.code ?? '');
  const isOver = isRefused || offer.id !== answered.id || !offer.isYourTurn;
  const putAnswer = usePutAnswer();
  const read = readTerms(terms);
  const isHere = useIsHere();

  async function send() {
    if (typeof cents !== 'number' || read === undefined || isOver) return;
    const card = paying.card && { paymentMethodId: paying.card.id };
    const { answer } = await counter.send({
      path: { offerId: answered.id },
      body: {
        clientId: counter.clientId,
        amountCents: cents,
        ...(isOnline && { ...read, ...card }),
      },
    });
    if (answer === undefined) return;
    putAnswer(answered.id, answer);
    tellSent(answer, 'Your answer is sent.', 'Your answer');
    if (isHere.current) onDone();
  }

  const tableMinutes = inCollection ? times?.collectionOfferMinutes : times?.boothOfferMinutes;
  const minutes = isOnline ? times?.onlineOfferMinutes : tableMinutes;
  const total = chargeOf(cents, read);
  return (
    <div className="stack">
      <Form id={FORM} onSend={send} error={counter.error}>
        <MoneyField
          label={isBuyer ? 'Your offer' : 'You ask for'}
          isRequired
          cents={cents}
          onCents={setCents}
          problem={problems('/amountCents')}
        />
        {priceCents !== null && (
          <Button onTap={() => setCents(priceCents)}>
            {isBuyer ? 'Offer' : 'Ask for'} the full {money(priceCents)}
          </Button>
        )}
        {isOnline && (
          <ShippingTerms
            you={you}
            terms={terms}
            onTerms={setTerms}
            problem={problems('/shippingCents')}
          />
        )}
      </Form>
      {isOnline && isBuyer && <Paying by={paying} />}
      <p className="muted">
        This ends the offer of {money(answered.amountCents)}.{' '}
        {isBuyer && !inCollection ? 'The seller' : answered.other.displayName} then has{' '}
        {spanText(minutes)} to answer.
      </p>
      {isBuyer && paying.card && total !== undefined && (
        <p>
          When the seller says yes, your {payCardText(paying.card)} is charged <b>{money(total)}</b>{' '}
          at once.
        </p>
      )}
      {isOver && (
        <Note kind="warn" text="This offer has changed. Close this and look at it again." />
      )}
      {!isRefused && (
        <Refused
          by={counter}
          values={{ price: priceCents === null ? undefined : money(priceCents) }}
          onAgain={send}
        />
      )}
      <Button
        kind="main"
        isSubmit={FORM}
        isBusy={counter.isSending}
        isDisabled={isOver || (isOnline && isBuyer && !paying.isReady)}
        needsConnection
      >
        Send{typeof cents === 'number' && `: ${money(cents)}`}
      </Button>
    </div>
  );
}
