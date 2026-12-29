'use client';
import { isReasonFor, REPORT_REASONS, type ReportReason, type ReportSubject } from '@app/domain';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';

interface ReportSheetProps {
  about: { itemId: string } | { messageId: string } | { handle: string } | { ratingId: string };
  isOpen: boolean;
  onClose: () => void;
  /** It is in a collection, and nobody has said that it is for sale. */
  isShownOnly?: boolean;
}

const REASONS: Record<ReportReason, string> = {
  scam: 'It looks like a scam',
  fake: 'The card is fake',
  stolen: 'It is stolen',
  wrong_card: 'It is not the card that it says',
  gone: 'It is not for sale any more',
  impersonation: 'This person pretends to be somebody else',
  abuse: 'It is insulting or threatening',
  spam: 'It is advertising',
  other: 'Something else',
};

function subjectOf(about: ReportSheetProps['about']): ReportSubject {
  if ('itemId' in about) return 'item';
  if ('messageId' in about) return 'message';
  return 'handle' in about ? 'person' : 'rating';
}

/** Tells us about something that is wrong. */
export function ReportSheet({ about, isOpen, onClose, isShownOnly = false }: ReportSheetProps) {
  return (
    <Sheet title="Report" isOpen={isOpen} onClose={onClose}>
      <ReportForm about={about} isShownOnly={isShownOnly} onDone={onClose} />
    </Sheet>
  );
}

function ReportForm({
  about,
  isShownOnly,
  onDone,
}: Pick<ReportSheetProps, 'about'> & { isShownOnly: boolean; onDone: () => void }) {
  const [reason, setReason] = useState<ReportReason>();
  const [note, setNote] = useState('');
  const [tries, setTries] = useState(0);
  const report = useSend('POST /v1/reports');
  const problems = problemsOf(report.error);
  const subject = subjectOf(about);

  async function send() {
    setTries(tries + 1);
    if (reason === undefined) return;
    const text = note.trim();
    const { answer } = await report.send({
      body: { ...about, reason, ...(text && { note: text }) },
    });
    if (!answer) return;
    toast('Thank you. We look at it.');
    onDone();
  }
  return (
    <Form onSend={send} error={report.error ?? tries}>
      <p>We look at every report. Nobody else learns of it, and you do not hear what came of it.</p>
      <Choice
        legend="What is wrong?"
        value={reason}
        onValue={setReason}
        options={REPORT_REASONS.filter(
          (one) => isReasonFor(one, subject) && !(isShownOnly && one === 'gone'),
        ).map((one) => ({
          value: one,
          label: REASONS[one],
        }))}
        problem={tries > 0 && reason === undefined ? 'Choose one of these.' : undefined}
      />
      <Field
        label="What should we know?"
        isLong
        isRequired={reason === 'other'}
        maxLength={1_000}
        value={note}
        onValue={setNote}
        problem={problems('/note')}
      />
      <Refused by={report} onAgain={send} />
      <Button kind="main" isSubmit isBusy={report.isSending} needsConnection>
        Send the report
      </Button>
    </Form>
  );
}
