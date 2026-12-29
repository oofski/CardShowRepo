'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { Input } from '../api/call.ts';
import { Icon } from '../parts/icons.tsx';

type Body = Input<'POST /v1/waitlist'>['body'];

/** `hash`: what a link to this page has at its end. It sets the tick, and never leaves the phone. */
const KINDS = [
  { id: 'sells', hash: '#selling', label: 'I sell at shows' },
  { id: 'buys', hash: '#buying', label: 'I buy' },
  { id: 'runsShows', hash: '#shows', label: 'I run shows' },
] as const;

/** What is wrong with a field. */
interface Problems {
  email?: string;
  place?: string;
}
const EMAIL_EMPTY = 'Type your email address.';
const EMAIL_WRONG = 'This is not a whole email address. Look for a typing mistake.';
const PLACE_WRONG = 'We cannot save this. Type only the name of the city or the show.';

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
    const isWrong = (path: string) => error?.details?.some((one) => one.path === path) ?? false;
    const problems = {
      ...(isWrong('/email') && { email: EMAIL_WRONG }),
      ...(isWrong('/place') && { place: PLACE_WRONG }),
    };
    return Object.keys(problems).length > 0 ? { problems } : { failure: 'ours' };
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
}

/** The only part of the website with a script of its own. It keeps nothing on the phone, and reports nothing. */
export function WaitlistForm({ apiUrl, appName, supportEmail }: FormProps) {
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
  const isTicked = (id: string) => field(id)?.checked ?? false;

  useEffect(() => {
    const kind = KINDS.find(({ hash }) => hash === location.hash);
    const box = kind && form.current?.querySelector<HTMLInputElement>(`#${kind.id}`);
    if (!box) return;
    box.checked = true;
    // Only once. Whoever takes the tick away, looks at another page and comes back does not want it again.
    history.replaceState(history.state, '', location.pathname + location.search);
  }, []);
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
    const place = field('place')?.value.trim() ?? '';
    const isWhole = email !== '' && (field('email')?.validity.valid ?? false);
    setTries((before) => before + 1);
    setFailure('');
    setProblems(isWhole ? {} : { email: email === '' ? EMAIL_EMPTY : EMAIL_WRONG });
    if (!isWhole) return;
    setSending(true);
    const outcome = await join(apiUrl, {
      email,
      sells: isTicked('sells'),
      buys: isTicked('buys'),
      runsShows: isTicked('runsShows'),
      ...(place !== '' && { place }),
    });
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
      </div>
    );
  }
  return (
    <div className="words">
      <h1>Join the waitlist.</h1>
      <p className="lead">
        {appName} is coming soon. It is the convenient marketplace for card shows. Leave your email,
        and we write to you when it opens.
      </p>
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
          <label htmlFor="email">Your email</label>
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
        <fieldset>
          <legend className="legend">
            What do you do? <span className="optional">Choose all that fit.</span>
          </legend>
          <div className="choices">
            {KINDS.map(({ id, label }) => (
              <label key={id} className="choice">
                <input id={id} type="checkbox" />
                <b>{label}</b>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="place">
            Your city, or a show you go to <span className="optional">If you like.</span>
          </label>
          <input
            id="place"
            type="text"
            autoComplete="off"
            maxLength={80}
            aria-invalid={problems.place !== undefined}
            aria-describedby={problems.place && 'place-problem'}
          />
          {problems.place && (
            <p className="problem" id="place-problem" role="alert">
              {problems.place}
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
    </div>
  );
}
