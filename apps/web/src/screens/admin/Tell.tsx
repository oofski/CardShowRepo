'use client';
import { isReasonFor, REPORT_REASONS, type ReportReason, type ReportSubject } from '@app/domain';
import { type ReactNode, useState } from 'react';

import type { Route } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { Notice } from '../../api/schema.ts';
import type { Send } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { DONE, outcomeText, REASONS } from '../people/notice-texts.ts';
import { REASON_NAMES } from './words.ts';

export interface Words {
  reason: ReportReason;
  note: string;
}
type By = Pick<Send<Route>, 'route' | 'error' | 'goesOnAt' | 'isSending'>;

/** The most that the API takes. */
export const NOTE_LENGTH = 1_000;

interface TellFormProps {
  /** What the button says: Take it down. */
  act: string;
  /** What happens besides the message. */
  effect: string;
  kind: Notice['kind'];
  subject: ReportSubject;
  /** Who reads it. */
  handle: string;
  /** It is down or locked already, so the API only closes the reports. */
  isUnread?: boolean;
  by: By;
  onSend: (words: Words) => unknown;
}

/** Something that is done to a person. They read why, and an admin sees what they will read before it is sent. */
export function TellForm(props: TellFormProps) {
  const { act, effect, kind, subject, handle, isUnread = false, by, onSend } = props;
  const [reason, setReason] = useState<ReportReason>();
  const [note, setNote] = useState('');
  const problems = problemsOf(by.error);
  const send = () => reason && onSend({ reason, note });
  return (
    <Form onSend={send} error={by.error}>
      <p>{effect}</p>
      <Select
        label="Why?"
        empty="Choose a reason"
        value={reason ?? ''}
        onValue={setReason}
        options={REPORT_REASONS.filter((one) => isReasonFor(one, subject)).map((one) => ({
          value: one,
          label: REASON_NAMES[one],
        }))}
        problem={problems('/reason')}
      />
      <NoteField handle={handle} value={note} onValue={setNote} problem={problems('/note')}>
        Never write that somebody has reported them, or who.
        {subject === 'message' && ' Do not say which conversation it is about.'}
      </NoteField>
      {isUnread ? (
        <p>
          <b>It is done already, so nobody reads this.</b> It only closes the reports.
        </p>
      ) : (
        reason && <Preview handle={handle} lines={[DONE[kind], REASONS[reason], note]} />
      )}
      <Refused by={by} onAgain={send} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={by.isSending}
        isDisabled={reason === undefined || note.trim() === ''}
      >
        {act}
      </Button>
    </Form>
  );
}

interface OutcomeFormProps {
  act: string;
  effect: string;
  kind: Notice['kind'];
  /** It stays as it is. Otherwise it is taken back. */
  isKept: boolean;
  handle: string;
  by: By;
  onSend: (note: string) => unknown;
}

/** The end of what was done to a person: it stays, or is taken back. */
export function OutcomeForm(props: OutcomeFormProps) {
  const { act, effect, kind, isKept, handle, by, onSend } = props;
  const [note, setNote] = useState('');
  const send = () => onSend(note);
  return (
    <Form onSend={send} error={by.error}>
      <p>{effect}</p>
      <NoteField
        handle={handle}
        value={note}
        onValue={setNote}
        problem={problemsOf(by.error)('/note')}
      >
        Never write that somebody has reported them, or who.
      </NoteField>
      <Preview handle={handle} lines={[outcomeText(kind, isKept), note]} />
      <Refused by={by} onAgain={send} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={by.isSending}
        isDisabled={note.trim() === ''}
      >
        {act}
      </Button>
    </Form>
  );
}

interface NoteFieldProps {
  /** Who reads it. */
  handle: string;
  value: string;
  onValue: (value: string) => void;
  problem: string | undefined;
  children: ReactNode;
}

function NoteField({ handle, children, ...rest }: NoteFieldProps) {
  return (
    <Field
      label={`What do you tell @${handle}?`}
      hint={children}
      isLong
      isRequired
      maxLength={NOTE_LENGTH}
      {...rest}
    />
  );
}

function Preview({ handle, lines }: { handle: string; lines: readonly string[] }) {
  return (
    <section className="admin-preview stack tight">
      <h3>@{handle} reads</h3>
      {lines
        .filter((line) => line.trim() !== '')
        .map((line, index) => (
          <p key={index} className="admin-typed">
            {line}
          </p>
        ))}
    </section>
  );
}
