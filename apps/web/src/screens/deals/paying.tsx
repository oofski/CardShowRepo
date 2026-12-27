'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { askAgain } from '../../api/queries.ts';
import type { PaymentMethod } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Select } from '../../parts/Field.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { CardForm } from '../../payments/CardForm.tsx';
import { AddressForm, AddressLines } from './AddressForm.tsx';

const CARDS = 'GET /v1/me/payment-methods';
const BRANDS: Record<string, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  discover: 'Discover',
  diners: 'Diners Club',
  jcb: 'JCB',
  unionpay: 'UnionPay',
};
/** Visa 4242 */
export const payCardText = ({ brand, last4 }: PaymentMethod): string =>
  `${BRANDS[brand] ?? 'Card'} ${last4}`;

/** What somebody needs before they can promise to buy something online. 'skip' as long as they buy at the table. */
export function usePaying(when: 'now' | 'skip') {
  const input = when === 'now' ? {} : 'skip';
  const address = useAnswer('GET /v1/me/address', input);
  const cards = useAnswer(CARDS, input);
  const [chosen, setChosen] = useState<string>();
  const all = cards.data?.paymentMethods;
  const card = all?.find(({ id }) => id === chosen) ?? all?.[0];
  return { address, cards, card, setChosen, isReady: address.data !== undefined && !!card };
}

/** Where it goes and which card pays. Nothing of it stands inside a <form>, because it has forms of its own. */
export function Paying({
  by: { address, cards, card, setChosen },
}: {
  by: ReturnType<typeof usePaying>;
}) {
  const [isChanging, setChanging] = useState(false);
  const isMissing = address.error?.code === 'not_found';
  return (
    <>
      <section className="stack tight">
        <p className="legend">Where should it go?</p>
        {isChanging || isMissing ? (
          <AddressForm address={address.data} onSaved={() => setChanging(false)} />
        ) : address.data !== undefined ? (
          <div className="line">
            <AddressLines address={address.data} />
            <Button onTap={() => setChanging(true)}>Change</Button>
          </div>
        ) : (
          <Waiting by={address} />
        )}
      </section>
      <section className="stack tight">
        {cards.data === undefined ? (
          <Waiting by={cards} />
        ) : (
          <>
            {card === undefined ? (
              <p className="legend">How do you pay?</p>
            ) : (
              <Select
                label="Which card pays?"
                value={card.id}
                onValue={setChosen}
                options={cards.data.paymentMethods.map((one) => ({
                  value: one.id,
                  label: payCardText(one),
                }))}
              />
            )}
            <AddPayCard known={cards.data.paymentMethods} onAdded={setChosen} />
          </>
        )}
      </section>
    </>
  );
}

function Waiting({ by }: { by: ReturnType<typeof usePaying>['address' | 'cards'] }) {
  return by.error === null ? <Loading onAgain={by.reload} /> : <Refused by={by} />;
}

interface AddPayCardProps {
  /** Those that are saved already. */
  known: readonly PaymentMethod[];
  onAdded: (id: string) => void;
}

/** Saves one more payment card, in the form of Stripe. */
export function AddPayCard({ known, onAdded }: AddPayCardProps) {
  const queries = useQueryClient();
  const start = useSend('POST /v1/me/payment-methods');
  const [open, setOpen] = useState<{ secret: string; isSent: boolean }>();

  async function begin() {
    const { answer } = await start.send({});
    if (answer !== undefined) setOpen({ secret: answer.clientSecret, isSent: false });
  }
  /** Only the list says that a card is there. It can come a moment after Stripe has it. */
  async function look() {
    await askAgain(queries, [CARDS, {}]);
    const cards = queries.getQueryData<Answer<typeof CARDS>>([CARDS, {}])?.paymentMethods ?? [];
    const added = cards.find(({ id }) => !known.some((one) => one.id === id));
    setOpen((now) => (added ? undefined : now && { ...now, isSent: true }));
    if (added) onAdded(added.id);
  }
  const isFirst = known.length === 0;
  return (
    <>
      <Refused by={start} onAgain={begin} />
      <Button isBusy={start.isSending} onTap={begin} needsConnection>
        {isFirst ? 'Add a payment card' : 'Use another payment card'}
      </Button>
      <Sheet title="Payment card" isOpen={open !== undefined} onClose={() => setOpen(undefined)}>
        {open?.isSent ? (
          <Note
            kind="info"
            text="Your card is not in the list yet."
            action={{ label: 'Look again', onTap: look }}
          />
        ) : (
          open && <CardForm clientSecret={open.secret} kind="save" onDone={look} />
        )}
      </Sheet>
    </>
  );
}
