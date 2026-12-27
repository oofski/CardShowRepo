'use client';
import { type ReactNode, useState } from 'react';

import { issueText } from '../../api/refusals.ts';
import { AuthError, type Contact } from '../../auth/session.ts';
import { authText } from '../../auth/texts.ts';
import { loadNewVersion } from '../../offline/start.tsx';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { useSecondsLeft } from '../../parts/TimeLeft.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { leftText } from '../../text/times.ts';
import { useAuthWork } from './auth-work.ts';
import { useProof } from './bot-check.tsx';
import { CodeField } from './CodeField.tsx';
import { type ContactKind, hiddenText, kindOf, readContact, typedOf } from './contact.ts';

/** Where a code went, and when. Without `sentAt` the address only waits in its field. */
export interface CodeStep {
  to?: Contact;
  sentAt?: number;
}

interface ByCodeProps {
  kind: ContactKind;
  /** Whoever keeps it on the phone: people look for the code in another app, and the phone may close this one. */
  step: CodeStep;
  onStep: (step: CodeStep) => void;
  send: (to: Contact, proof?: string) => Promise<void>;
  confirm: (to: Contact, code: string) => Promise<void>;
  /** A second contact of somebody who is signed in. */
  isAdding?: boolean;
  /** Below the button that sends the code. */
  children?: ReactNode;
}

/** The sign-in server lets nobody have two codes within a minute. */
const NEXT_AFTER_MS = 60_000;
const WRONG_CONTACT: Record<ContactKind, string> = {
  email: issueText('/email', 'invalid_format'),
  phone: 'Write the number with its area code, such as 202 555 0100.',
};

/** Somebody shows that an address or a number is theirs: it goes there, and they type it here. */
export function ByCode({
  kind,
  step,
  onStep,
  send,
  confirm,
  isAdding = false,
  children,
}: ByCodeProps) {
  const { app } = useServices();
  const work = useAuthWork();
  // Only the sign-in itself is open to everybody.
  const proof = useProof(isAdding ? undefined : app.turnstileKey);
  const { to, sentAt } = step;
  const isSending = work.doing === 'send';
  const change = (next: CodeStep) => {
    work.forget();
    onStep(next);
  };

  const sendTo = (contact: Contact) =>
    work.run('send', async () => {
      try {
        await send(contact, proof.take());
      } catch (error) {
        if (!(error instanceof AuthError) || error.code !== 'captcha_failed') throw error;
        // The check was switched on after this phone got the app. The next version begins with the address.
        onStep({ to: contact });
        if (!(await loadNewVersion())) onStep({ ...step, to: contact });
        throw error;
      }
      onStep({ to: contact, sentAt: Date.now() });
    });

  if (to === undefined || sentAt === undefined) {
    return (
      <AddressForm
        kind={kind}
        first={to && kindOf(to) === kind ? typedOf(to) : ''}
        error={work.error}
        isAdding={isAdding}
        isSending={isSending}
        isReady={proof.isReady}
        onSend={sendTo}
        onHasCode={(contact) => change({ to: contact, sentAt: Date.now() })}
        box={proof.box}
      >
        {children}
      </AddressForm>
    );
  }
  const sendAgain = async () => {
    if (await sendTo(to)) toast('A new code is on its way.');
  };
  return (
    <div className="stack">
      <p>Type the numbers that we sent to {hiddenText(to)}.</p>
      <CodeField
        error={work.error}
        isAdding={isAdding}
        isBusy={work.doing === 'confirm'}
        onCode={(code) => work.run('confirm', () => confirm(to, code))}
      />
      {proof.box}
      <SendAgain sentAt={sentAt} isBusy={isSending} isReady={proof.isReady} onTap={sendAgain} />
      <Button onTap={() => change({ to })}>
        {'email' in to ? 'Use another address' : 'Use another number'}
      </Button>
    </div>
  );
}

function SendAgain({
  sentAt,
  isBusy,
  isReady,
  onTap,
}: {
  sentAt: number;
  isBusy: boolean;
  isReady: boolean;
  onTap: () => Promise<void>;
}) {
  const seconds = useSecondsLeft(sentAt + NEXT_AFTER_MS);
  return (
    <Button isBusy={isBusy} isDisabled={seconds > 0 || !isReady} onTap={onTap}>
      {seconds > 0 ? `Send it again in ${leftText(seconds * 1_000, 0)}` : 'Send it again'}
    </Button>
  );
}

interface AddressFormProps {
  kind: ContactKind;
  first: string;
  error: AuthError | undefined;
  isAdding: boolean;
  isSending: boolean;
  isReady: boolean;
  onSend: (to: Contact) => Promise<unknown>;
  onHasCode: (to: Contact) => void;
  box: ReactNode;
  children: ReactNode;
}

function AddressForm({
  kind,
  first,
  error,
  isAdding,
  isSending,
  isReady,
  onSend,
  onHasCode,
  box,
  children,
}: AddressFormProps) {
  const [typed, setTyped] = useState(first);
  const [isWrong, setWrong] = useState(false);
  const code = error?.code;
  /** About what stands in the field, so it is said there. */
  let problem: string | undefined;
  if (isWrong || code === 'validation_failed') problem = WRONG_CONTACT[kind];
  else if (error && code?.endsWith('_exists')) problem = authText(error);
  const to = readContact(kind, typed);
  // The answer can get lost while the code is on its way, and then the next one is refused for a minute.
  const mayHaveOne =
    error !== undefined && (error.status === 0 || error.status === 429 || error.status >= 500);
  const isEmail = kind === 'email';
  return (
    <Form
      error={problem}
      onSend={() => {
        setWrong(to === undefined);
        return to && onSend(to);
      }}
    >
      <Field
        label={isEmail ? 'Email' : 'Phone number'}
        type={isEmail ? 'text' : 'tel'}
        inputMode={isEmail ? 'email' : 'tel'}
        autoComplete={isEmail ? 'email' : 'tel'}
        autoCapitalize="none"
        isRequired
        value={typed}
        onValue={(value) => {
          setTyped(value);
          setWrong(false);
        }}
        problem={problem}
      />
      {box}
      {error && problem === undefined && (
        <Note
          kind="bad"
          text={authText(error, isAdding)}
          {...(mayHaveOne &&
            to && { action: { label: 'I have a code', onTap: () => onHasCode(to) } })}
        />
      )}
      <Button kind="main" isSubmit isBusy={isSending} isDisabled={!isReady}>
        Send the code
      </Button>
      {children}
    </Form>
  );
}
