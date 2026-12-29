'use client';
import { type ReactNode, useRef, useState } from 'react';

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
import { useFirstFocus } from './first-focus.ts';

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
  /** 'known': it is theirs already, so there is no code. */
  send: (to: Contact, proof?: string) => Promise<'sent' | 'known'>;
  confirm: (to: Contact, code: string) => Promise<void>;
  /** It is theirs now. Missing at the sign-in, where the app goes on by itself. */
  onDone?: () => Promise<void>;
  /** A second contact of somebody who is signed in. */
  isAdding?: boolean;
  /** It takes the place of another form. */
  isNext?: boolean;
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
  onDone,
  isAdding = false,
  isNext = false,
  children,
}: ByCodeProps) {
  const { app } = useServices();
  // They do not wait for each other: the first code often comes while somebody asks for the next one.
  const sending = useAuthWork();
  const confirming = useAuthWork();
  // Only the sign-in itself is open to everybody.
  const proof = useProof(isAdding ? undefined : app.turnstileKey);
  const { to, sentAt } = step;
  const [takesFocus, setTakesFocus] = useState(isNext);
  /** When a code went out, or may have. */
  const lastSentAt = useRef(sentAt ?? 0);
  /** Goes up when nobody needs a code any more that is on its way: the one before was right, or the address is wrong. */
  const round = useRef(0);
  const forget = () => {
    sending.forget();
    confirming.forget();
  };
  const change = (next: CodeStep) => {
    round.current += 1;
    forget();
    setTakesFocus(true);
    onStep(next);
  };
  const finish = async () => {
    round.current += 1;
    await onDone?.();
  };

  const sendTo = (contact: Contact, isAgain = false) => {
    forget();
    return sending.run(async () => {
      const startedAt = Date.now();
      const startedIn = round.current;
      try {
        if ((await send(contact, proof.take())) === 'known') return await finish();
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        const { status, code } = error;
        if (status === 0 || status >= 500) lastSentAt.current = startedAt;
        if (round.current !== startedIn) return;
        // The server has one name for "once a minute" and for "no more for anybody".
        const isTooSoon = startedAt - lastSentAt.current < NEXT_AFTER_MS;
        if (isTooSoon && code.endsWith('_send_rate_limit')) throw new AuthError(429, 'too_soon');
        if (code !== 'captcha_failed') throw error;
        // The check was switched on after this phone got the app. The next version begins with the address. On a bad
        // connection it takes its time, and then loads when it is there.
        onStep({ to: contact });
        const patience = new Promise<false>((resolve) => setTimeout(resolve, 10_000, false));
        const isComing = await Promise.race([loadNewVersion(), patience]);
        if (!isComing) onStep({ ...step, to: contact });
        throw error;
      }
      lastSentAt.current = Date.now();
      if (round.current !== startedIn) return;
      onStep({ to: contact, sentAt: lastSentAt.current });
      if (isAgain) toast('A new code is on its way.');
    });
  };
  const tryCode = (contact: Contact, code: string) => {
    forget();
    return confirming.run(async () => {
      await confirm(contact, code);
      await finish();
    });
  };

  if (to === undefined || sentAt === undefined) {
    return (
      <AddressForm
        kind={kind}
        first={to && kindOf(to) === kind ? typedOf(to) : ''}
        error={sending.error}
        isAdding={isAdding}
        isNext={takesFocus}
        isSending={sending.isBusy}
        isReady={proof.isReady}
        onSend={sendTo}
        onHasCode={(contact) => change({ to: contact, sentAt: Date.now() })}
        box={proof.box}
      >
        {children}
      </AddressForm>
    );
  }
  return (
    <div className="stack">
      <p>
        {app.hasMailCodes ? 'Type the numbers that we sent to' : 'Type the code of'}{' '}
        {hiddenText(to)}.
      </p>
      <CodeField
        error={confirming.error ?? sending.error}
        isAdding={isAdding}
        isBusy={confirming.isBusy}
        onCode={(code) => tryCode(to, code)}
      />
      {proof.box}
      {/* In a test version it would be the same code. */}
      {app.hasMailCodes && (
        <SendAgain
          sentAt={sentAt}
          isBusy={sending.isBusy}
          isReady={proof.isReady}
          onTap={() => sendTo(to, true)}
        />
      )}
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
  onTap: () => Promise<unknown>;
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
  isNext: boolean;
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
  isNext,
  isSending,
  isReady,
  onSend,
  onHasCode,
  box,
  children,
}: AddressFormProps) {
  const { hasMailCodes } = useServices().app;
  const [typed, setTyped] = useState(first);
  const [isWrong, setWrong] = useState(false);
  const place = useFirstFocus(isNext);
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
    <div ref={place}>
      <Form
        error={problem}
        onSend={() => {
          setWrong(to === undefined);
          return to && onSend(to);
        }}
      >
        {!hasMailCodes && (
          <Note
            kind="info"
            text={`This is a test version. ${isAdding ? 'Use' : 'Sign in with'} a test number and its code. No message is sent.`}
          />
        )}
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
            text={authText(error, isAdding, hasMailCodes)}
            {...(mayHaveOne &&
              to && { action: { label: 'I have a code', onTap: () => onHasCode(to) } })}
          />
        )}
        <Button kind="main" isSubmit isBusy={isSending} isDisabled={!isReady}>
          {hasMailCodes ? 'Send the code' : 'Go on'}
        </Button>
        {children}
      </Form>
    </div>
  );
}
