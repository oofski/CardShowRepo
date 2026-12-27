'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import type { Input } from '../../api/call.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { money } from '../../text/money.ts';

export type DisputeAnswer = Input<'POST /v1/disputes/{disputeId}/answer'>['body']['answer'];

interface AnswerSheetProps {
  disputeId: string;
  answer: DisputeAnswer | undefined;
  chargedCents: number;
  /** The buyer has it, whatever is wrong with it. */
  hasCard: boolean;
  onClose: () => void;
}

/** What each answer means. It is said before, because none of them can be taken back. */
const ANSWERS: Record<
  DisputeAnswer,
  { title: string; text: (amount: string, hasCard: boolean) => string; button: string }
> = {
  refund: {
    title: 'Give the money back',
    text: (amount, hasCard) =>
      `The buyer gets ${amount} back${hasCard ? ', and keeps the card' : ''}.`,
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

function AnswerForm({
  disputeId,
  answer,
  chargedCents,
  hasCard,
  onDone,
}: { answer: DisputeAnswer; onDone: () => void } & Pick<
  AnswerSheetProps,
  'disputeId' | 'chargedCents' | 'hasCard'
>) {
  const [note, setNote] = useState('');
  const { text, button } = ANSWERS[answer];
  const isContest = answer === 'contest';
  const reply = useSend('POST /v1/disputes/{disputeId}/answer', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/sales', 'GET /v1/deals'],
  });
  async function send() {
    const said = note.trim();
    const result = await reply.send({
      path: { disputeId },
      body: { answer, ...(said !== '' && { note: said }) },
    });
    if (result.answer === undefined) return;
    toast('Your answer is sent.');
    onDone();
  }
  return (
    <Form onSend={send} error={reply.error}>
      <p>{text(money(chargedCents), hasCard)}</p>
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
      <Refused by={reply} onAgain={send} />
      {reply.error?.code === 'address_required' && (
        <Button href="/account/address">Add my address</Button>
      )}
      <Button kind="main" isSubmit isBusy={reply.isSending} needsConnection>
        {button}
      </Button>
      <Button kind="second" onTap={onDone}>
        Not now
      </Button>
    </Form>
  );
}
