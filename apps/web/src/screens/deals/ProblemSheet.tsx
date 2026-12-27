'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useSettings } from '../../person.tsx';
import { problemWords, spanText } from '../../text/states.ts';
import { AddEvidence, EvidencePhotos } from './Evidence.tsx';

type Reason = 'damaged' | 'fake' | 'wrong_item' | 'not_received';

interface ProblemSheetProps {
  sale: SaleDetail;
  isOpen: boolean;
  onClose: () => void;
}

/** A buyer says that something is wrong with a card, or that it never came. */
export function ProblemSheet({ sale, isOpen, onClose }: ProblemSheetProps) {
  return (
    <Sheet title="Report a problem" isOpen={isOpen} onClose={onClose}>
      <ProblemForm sale={sale} onDone={onClose} />
    </Sheet>
  );
}

function ProblemForm({ sale, onDone }: { sale: SaleDetail; onDone: () => void }) {
  const { id, actions, photos } = sale;
  const reasons: Reason[] = [
    ...(actions.includes('report_problem') ? (['damaged', 'fake', 'wrong_item'] as const) : []),
    ...(actions.includes('report_not_received') ? (['not_received'] as const) : []),
  ];
  const [reason, setReason] = useState<Reason | undefined>(
    reasons.length === 1 ? reasons[0] : undefined,
  );
  const [note, setNote] = useState('');
  const [isAsked, setAsked] = useState(false);
  const minutes = useSettings()?.times.disputeAnswerMinutes;
  const report = useSend('POST /v1/sales/{saleId}/dispute', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/sales', 'GET /v1/deals'],
  });

  async function send() {
    setAsked(true);
    if (reason === undefined) return;
    const { answer } = await report.send({ path: { saleId: id }, body: { reason, note } });
    if (answer === undefined) return;
    toast('The seller knows about it now.');
    onDone();
  }
  return (
    <div className="stack">
      <Form id="problem" onSend={send} error={report.error}>
        <Choice
          legend="What is wrong?"
          value={reason}
          onValue={setReason}
          options={reasons.map((value) => ({ value, label: problemWords(value) }))}
          problem={isAsked && reason === undefined ? 'Please choose one.' : undefined}
        />
        <Field
          label="Tell the seller about it"
          isLong
          isRequired
          autoCapitalize="sentences"
          value={note}
          onValue={setNote}
          problem={problemsOf(report.error)('/note')}
        />
      </Form>
      {reason !== undefined && reason !== 'not_received' && (
        <section className="stack tight">
          <p className="legend">Photos that show it</p>
          <EvidencePhotos
            photos={photos.filter(({ from }) => from === 'buyer')}
            onBroken={() => {}}
          />
          <AddEvidence saleId={id} />
        </section>
      )}
      <p className="muted">
        The seller has {spanText(minutes)} to answer. Until then nobody gets the money.
      </p>
      <Refused by={report} onAgain={send} />
      <Button kind="main" isSubmit="problem" isBusy={report.isSending} needsConnection>
        Send it to the seller
      </Button>
    </div>
  );
}
