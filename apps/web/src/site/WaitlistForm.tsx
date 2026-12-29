'use client';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { Input } from '../api/call.ts';
import { Icon } from '../parts/icons.tsx';
import { readContact } from '../screens/people/contact.ts';

type Body = Input<'POST /v1/waitlist'>['body'];

/** What is wrong with a field. */
interface Problems {
  email?: string;
  phone?: string;
}
const EMAIL_EMPTY = 'Type your email address.';
const EMAIL_WRONG = 'This is not a whole email address. Look for a typing mistake.';
const PHONE_WRONG = 'This is not a whole US phone number. Correct it, or leave it empty.';

/** A number: so many seconds until we take more people. */
type Failure = 'silent' | 'ours' | number;
type Outcome = 'joined' | { problems: Problems } | { failure: Failure };

/** The Wi-Fi of a hall can need long, and nobody watches a button for longer. */
const PATIENCE_MS = 20_000;

/** From the phone and not from our web server, so that the API counts people and not us. The same twice does no harm. */
async function join(apiUrl: string, body: Body): Promise<Outcome> {
  try {
    const response = await fetch(`${apiUrl}/v1/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    // Nothing else is a yes: the login page of a Wi-Fi answers 200.
    if (response.status === 204) return 'joined';
    if (response.status === 429) {
      return { failure: Number(response.headers.get('retry-after')) || 60 };
    }
    if (response.status !== 400) return { failure: 'ours' };
    const { error } = (await response.json()) as { error?: { details?: { path: string }[] } };
    const isWrong = error?.details?.some(({ path }) => path === '/email') ?? false;
    // It takes every phone number that this form sends.
    return isWrong ? { problems: { email: EMAIL_WRONG } } : { failure: 'ours' };
  } catch {
    return { failure: 'silent' };
  }
}

function failureText(failure: Failure, supportEmail: string): string {
  if (failure === 'silent') {
    return `No answer came. Are you online? You can send it again: nobody is on the list twice. Or write to ${supportEmail}.`;
  }
  if (failure === 'ours') {
    return `This did not work, and it is not your fault. Try again in a minute, or write to ${supportEmail}.`;
  }
  const time = failure <= 60 ? 'a minute' : `${Math.ceil(failure / 60)} minutes`;
  return `Too many people are joining at this moment. Try again in ${time}, or write to ${supportEmail}.`;
}

const never = () => () => {};

interface FormProps {
  apiUrl: string;
  appName: string;
  supportEmail: string;
  /** Stands below the button: who may join, and what we do with what they type. */
  children: ReactNode;
}

/** The only part of the website with a script of its own. It keeps nothing on the phone, and reports nothing. */
export function WaitlistForm({ apiUrl, appName, supportEmail, children }: FormProps) {
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Until the script is there the button is off, and then the key Enter does nothing either. Otherwise the browser would
  // send the form itself. The fields have no name, so that even then no email gets into an address and so into a log.
  const isReady = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const [isSending, setSending] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  /** A screen reader only says what is new, so a mistake that is still there has to be new each time. */
  const [tries, setTries] = useState(0);
  const [failure, setFailure] = useState('');
  const [joined, setJoined] = useState('');

  // React does not hold what is typed, so nothing is lost that somebody has typed before the script came.
  const field = (id: string) => form.current?.querySelector<HTMLInputElement>(`#${id}`);

  // The key "Go" of a phone sends it from the first field too, with the button far below, under the keyboard. The focus
  // closes the keyboard, and brings the button into view.
  useEffect(() => {
    if (isSending) button.current?.focus();
  }, [isSending]);
  // What went wrong stands above the button and has moved it down.
  useEffect(() => {
    if (failure !== '') button.current?.scrollIntoView({ block: 'nearest' });
  }, [failure]);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problems]);
  useEffect(() => {
    if (joined !== '') heading.current?.focus();
  }, [joined]);

  async function send() {
    const email = field('email')?.value.trim() ?? '';
    const typed = field('phone')?.value.trim() ?? '';
    const isWhole = email !== '' && (field('email')?.validity.valid ?? false);
    const contact = typed === '' ? undefined : readContact('phone', typed);
    const phone = contact && 'phone' in contact ? contact.phone : undefined;
    const isPhoneWrong = typed !== '' && !phone?.startsWith('+1');
    setTries((before) => before + 1);
    setFailure('');
    setProblems({
      ...(!isWhole && { email: email === '' ? EMAIL_EMPTY : EMAIL_WRONG }),
      ...(isPhoneWrong && { phone: PHONE_WRONG }),
    });
    if (!isWhole || isPhoneWrong) return;
    setSending(true);
    const outcome = await join(apiUrl, { email, ...(phone !== undefined && { phone }) });
    setSending(false);
    if (outcome === 'joined') setJoined(email);
    else if ('problems' in outcome) setProblems(outcome.problems);
    else setFailure(failureText(outcome.failure, supportEmail));
  }

  if (joined !== '') {
    return (
      <div className="words">
        <span className="done-mark">
          <Icon name="check" />
        </span>
        <h1 ref={heading} tabIndex={-1}>
          You are on the list.
        </h1>
        <p className="lead">
          We write to <b className="email">{joined}</b> when {appName} opens.
        </p>
        <p className="join-note">
          To leave the list, write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a> from the
          same address.
        </p>
      </div>
    );
  }
  return (
    <div className="words">
      <h1>Join the waitlist.</h1>
      <p className="lead">We tell you when {appName} opens.</p>
      <noscript>
        <p className="note warn">
          This form needs JavaScript. You can also write to {supportEmail}, and we add you.
        </p>
      </noscript>
      <form
        ref={form}
        className="join"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!isSending) send().catch(() => setFailure(failureText('ours', supportEmail)));
        }}
      >
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            required
            aria-invalid={problems.email !== undefined}
            aria-describedby={problems.email && 'email-problem'}
          />
          {problems.email && (
            <p key={tries} className="problem" id="email-problem" role="alert">
              {problems.email}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="phone">
            Phone number <span className="optional">Optional</span>
          </label>
          <input
            id="phone"
            type="tel"
            autoComplete="tel"
            maxLength={30}
            aria-invalid={problems.phone !== undefined}
            aria-describedby={problems.phone && 'phone-problem'}
          />
          {problems.phone && (
            <p key={tries} className="problem" id="phone-problem" role="alert">
              {problems.phone}
            </p>
          )}
        </div>
        {failure !== '' && (
          <p className="note bad" role="alert">
            {failure}
          </p>
        )}
        <button
          ref={button}
          type="submit"
          className="button main"
          disabled={!isReady}
          // Not "disabled", or the button would lose the focus while it works.
          aria-disabled={isSending}
          aria-busy={isSending}
        >
          Join the waitlist
        </button>
        <p className="sr" role="status">
          {isSending && 'One moment, please.'}
        </p>
      </form>
      <p className="join-note">{children}</p>
    </div>
  );
}
