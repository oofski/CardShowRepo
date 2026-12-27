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

export default function PaymentCards() {
  const payments = usePayments();
  return payments ? <Cards /> : <PaymentsOff />;
}

function Cards() {
  const cards = useAnswer('GET /v1/me/payment-methods', {});
  const remove = useSend('DELETE /v1/me/payment-methods/{paymentMethodId}', {
    refresh: ['GET /v1/me/payment-methods'],
  });

  async function takeAway(card: PaymentMethod) {
    const isSure = await ask({
      title: `Remove ${payCardText(card)}?`,
      text: 'You can add it again at any time.',
      yes: 'Remove it',
      no: 'Keep it',
    });
    if (!isSure) return;
    const { error } = await remove.send({ path: { paymentMethodId: card.id } });
    if (error === undefined) toast(`${payCardText(card)} is removed.`);
  }
  return (
    <Frame title="Payment cards" back="/account">
      <div className="stack narrow">
        <p>
          You pay with one of these when you buy online. A seller never sees them, and neither do
          we: Stripe keeps them.
        </p>
        <Refused by={remove} />
        <Loaded by={cards}>
          {({ paymentMethods }) => (
            <>
              {paymentMethods.length === 0 ? (
                <Empty text="No payment card yet." />
              ) : (
                <ul className="rows">
                  {paymentMethods.map((card) => (
                    <li className="row" key={card.id}>
                      <div className="row-main">
                        <span className="row-text">
                          <b>{payCardText(card)}</b>
                          <span className="muted">
                            Good until {String(card.expMonth).padStart(2, '0')}/{card.expYear}
                          </span>
                        </span>
                      </div>
                      <Button isDisabled={remove.isSending} onTap={() => takeAway(card)}>
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <AddPayCard known={paymentMethods} onAdded={() => toast('Your card is saved.')} />
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}
