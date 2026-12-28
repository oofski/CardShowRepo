'use client';
import type { PaymentMethod } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { AddPayCard, payCardText } from './paying.tsx';
import { PaymentsOff } from './PaymentsOff.tsx';

const ROUTE = 'GET /v1/me/payment-methods';

export default function PaymentCards() {
  const payments = usePayments();
  const cards = useAnswer(ROUTE, {});
  // Whoever has saved one before can still take it away.
  if (!payments && !cards.data?.paymentMethods.length) return <PaymentsOff />;
  return (
    <Frame title="Payment cards" back="/account">
      <div className="stack narrow">
        <p>
          You pay with one of these when you buy online. A seller never sees them, and neither do
          we: Stripe keeps them.
        </p>
        <Loaded by={cards}>
          {({ paymentMethods }) => (
            <>
              {paymentMethods.length === 0 ? (
                <Empty text="No payment card yet." />
              ) : (
                paymentMethods.map((card) => (
                  <OneCard key={card.id} card={card} canAdd={payments} />
                ))
              )}
              {payments && (
                <AddPayCard known={paymentMethods} onAdded={() => toast('Your card is saved.')} />
              )}
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

function OneCard({ card, canAdd }: { card: PaymentMethod; canAdd: boolean }) {
  const name = payCardText(card);
  const remove = useSend('DELETE /v1/me/payment-methods/{paymentMethodId}', { refresh: [ROUTE] });

  async function takeAway() {
    const isSure = await ask({
      title: `Remove ${name}?`,
      ...(canAdd && { text: 'You can add it again at any time.' }),
      yes: 'Remove it',
      no: 'Keep it',
    });
    if (!isSure) return;
    const { error } = await remove.send({ path: { paymentMethodId: card.id } });
    if (error === undefined || error.code === 'not_found') toast(`${name} is removed.`);
  }
  return (
    <section className="panel stack tight">
      <div className="line">
        <span className="row-text">
          <b>{name}</b>
          <span className="muted">
            Good until {String(card.expMonth).padStart(2, '0')}/{card.expYear}
          </span>
        </span>
        <Button needsConnection isBusy={remove.isSending} onTap={takeAway}>
          Remove
        </Button>
      </div>
      {remove.error?.code !== 'not_found' && <Refused by={remove} />}
    </section>
  );
}
