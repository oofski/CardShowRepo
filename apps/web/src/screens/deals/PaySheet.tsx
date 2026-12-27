'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import type { SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { CardForm } from '../../payments/CardForm.tsx';
import { run } from '../../run.ts';
import { money } from '../../text/money.ts';
import { moneyText } from '../../text/states.ts';

interface PaySheetProps {
  sale: SaleDetail;
  isOpen: boolean;
  onClose: () => void;
}

/** Pays for a purchase whose card was refused, or whose bank wants to ask. It is one payment, however often somebody tries. */
export function PaySheet({ sale, isOpen, onClose }: PaySheetProps) {
  return (
    <Sheet title={`Pay ${money(sale.chargedCents)}`} isOpen={isOpen} onClose={onClose}>
      <PayForm sale={sale} onClose={onClose} />
    </Sheet>
  );
}

function PayForm({ sale, onClose }: Pick<PaySheetProps, 'sale' | 'onClose'>) {
  const pay = useSend('POST /v1/sales/{saleId}/pay', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/deals', 'GET /v1/sales'],
  });
  /** null: there is nothing to do, because the payment is on its way or done. */
  const [secret, setSecret] = useState<string | null>();
  const [state, setState] = useState(sale.paymentState);

  /** Before the form it gives the secret, and after it the answer to whether that has worked. */
  async function look(isAfter: boolean) {
    const { answer } = await pay.send({ path: { saleId: sale.id } });
    if (answer === undefined) return;
    const { paymentState } = answer.sale;
    if (isAfter && paymentState !== 'failed') {
      if (paymentState === 'paid') toast('Paid.');
      onClose();
      return;
    }
    setState(paymentState);
    setSecret(answer.clientSecret);
  }
  const begin = useEffectEvent(() => run(() => look(false)));
  useEffect(() => begin(), []);

  if (secret === undefined) {
    return pay.error ? <Refused by={pay} onAgain={() => look(false)} /> : <Loading />;
  }
  if (secret === null) {
    return (
      <>
        <Note kind="info" text={moneyText({ you: 'buyer', paymentState: state })} />
        <Button onTap={onClose}>All right</Button>
      </>
    );
  }
  return (
    <>
      <p>
        {sale.paymentProblem === 'confirm'
          ? 'Type your card once more. Then your bank asks you.'
          : 'Your card was refused. Use another one.'}
      </p>
      <CardForm
        clientSecret={secret}
        kind="pay"
        label={`Pay ${money(sale.chargedCents)}`}
        onDone={() => look(true)}
      />
      <Refused by={pay} onAgain={() => look(true)} />
    </>
  );
}
