'use client';
import { useState } from 'react';

import type { Input } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { money } from '../../text/money.ts';
import { AddressForm } from './AddressForm.tsx';
import { useIsHere } from '../../here.ts';

export type DisputeAnswer = Input<'POST /v1/disputes/{disputeId}/answer'>['body']['answer'];

interface AnswerSheetProps {
  sale: SaleDetail;
  dispute: NonNullable<SaleDetail['dispute']>;
  answer: DisputeAnswer | undefined;
  onClose: () => void;
}

/** Where the card is when the money goes back. */
function cardAfterRefund({ dispute, sale }: Pick<AnswerSheetProps, 'dispute' | 'sale'>): string {
  if (sale.returnShipment !== null) return '. The card is on its way to you.';
  return dispute.reason === 'not_received' ? '.' : ', and keeps the card.';
}

/** What each answer means. It is said before, because none of them can be taken back. */
const ANSWERS: Record<
  DisputeAnswer,
  { title: string; text: (amount: string, card: string) => string; button: string }
> = {
  refund: {
    title: 'Give the money back',
    text: (amount, card) => `The buyer gets ${amount} back${card}`,
    button: 'Give the money back',
  },
  return: {
    title: 'Take the card back',
    text: (amount) =>
      `The buyer sees your address and sends the card there. Once you have it, they get ${amount} back.`,
    button: 'Take the card back',
  },
  contest: {
    title: 'I do not agree',
    text: () => 'We look at what both of you say, and then we decide.',
    button: 'Send it to us',
  },
};

/** A seller answers a problem. */
export function AnswerSheet({ answer, onClose, ...form }: AnswerSheetProps) {
  return (
    <Sheet
      title={answer === undefined ? '' : ANSWERS[answer].title}
      isOpen={answer !== undefined}
      onClose={onClose}
    >
      {answer && <AnswerForm answer={answer} {...form} onDone={onClose} />}
    </Sheet>
  );
}

const FORM = 'answer';

function AnswerForm({
  sale,
  dispute,
  answer,
  onDone,
}: Pick<AnswerSheetProps, 'sale' | 'dispute'> & { answer: DisputeAnswer; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { text, button } = ANSWERS[answer];
  const isContest = answer === 'contest';
  const reply = useSend('POST /v1/disputes/{disputeId}/answer', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/sales', 'GET /v1/deals'],
  });
  const isHere = useIsHere();
  // It goes to the address of the owner, who is the only one that reads the fees. Nobody else can help with theirs.
  const needsAddress = reply.error?.code === 'address_required' && sale.fees !== null;

  async function send() {
    const said = note.trim();
    const result = await reply.send({
      path: { disputeId: dispute.id },
      body: { answer, ...(said !== '' && { note: said }) },
    });
    if (result.answer === undefined) return;
    toast('Your answer is sent.');
    if (isHere.current) onDone();
  }
  return (
    <div className="stack">
      <Form id={FORM} onSend={send} error={reply.error}>
        <p>{text(money(sale.chargedCents), cardAfterRefund({ sale, dispute }))}</p>
        <Field
          label={isContest ? 'Why not?' : 'A word to the buyer (you can leave it empty)'}
          isLong
          isRequired={isContest}
          autoCapitalize="sentences"
          value={note}
          onValue={setNote}
          problem={problemsOf(reply.error)('/note')}
          hint="The buyer reads it. You can send this once."
        />
      </Form>
      <Refused by={reply} onAgain={send} />
      {/* Here, because its page is only there while people can pay online. A card can come back after that. */}
      {needsAddress ? (
        <AddressForm address={undefined} onSaved={send} />
      ) : (
        <Button kind="main" isSubmit={FORM} isBusy={reply.isSending} needsConnection>
          {button}
        </Button>
      )}
      <Button kind="second" onTap={onDone}>
        Not now
      </Button>
    </div>
  );
}
