'use client';
import type { ApiError, Route } from '../api/call.ts';
import { needOf } from '../api/needs.ts';
import { loadTexts, meaningOf, type Refusal, refusalText, waitText } from '../api/refusal-text.ts';
import { mayPass } from '../api/repeat.ts';
import { stepFor } from '../auth/steps.ts';
import { later } from '../later.ts';
import { testing } from '../world.ts';
import { NotHere } from './NotHere.tsx';
import { Note } from './Note.tsx';
import { useSecondsLeft } from './TimeLeft.tsx';

const useAllTexts = later(loadTexts);

/** Where the way out of a refusal leads from here. A step of the sign-in comes back afterwards. */
export function addressOf({ href }: NonNullable<Refusal['todo']>): string {
  const { pathname, search } = location;
  const isStep = href === '/sign-in' || href === '/welcome';
  return isStep ? stepFor(href, pathname + search) : href || pathname;
}

interface RefusedProps {
  /** What useSend(), useAnswer() or useList() gave. Nothing shows as long as all is well. */
  by: {
    route: Route;
    error: ApiError | null | undefined;
    goesOnAt?: number | undefined;
    reload?: () => void;
  };
  /** For words such as {price} in the text, see refusals.json. */
  values?: Record<string, string | number | undefined>;
  /** Sends it again after a tap. Something that is only read loads again by itself. */
  onAgain?: () => unknown;
}

/** Why something did not work and what to do about it, or how long it takes until it goes on. Next to what caused it. */
export function Refused({ by: { route, error, goesOnAt, reload }, values, onAgain }: RefusedProps) {
  const seconds = useSecondsLeft(goesOnAt);
  useAllTexts(Boolean(error)); // the text can be one of them, and then it shows as soon as they are here
  if (!error) return null;
  if (goesOnAt !== undefined) {
    const text = (
      <>
        <span className="sr">{waitText(error)}</span>
        <span aria-hidden="true">{waitText(error, seconds)}</span>
      </>
    );
    return <Note kind="info" text={text} />;
  }
  const { text, todo } = refusalText(route, error, values);
  const isMissing = route.startsWith('GET ') && meaningOf(route, error) === 'not_found';
  if (isMissing && testing()) return <NotHere text={text} />;
  // Nothing went wrong when it is only part of a larger plan.
  const kind = error.code === 'plan_required' ? 'info' : 'bad';
  const again = onAgain ?? reload;
  // Words that stand on the page and not in its address are changed right there.
  if (todo !== undefined && (todo.href !== '' || location.search !== '')) {
    return <Note kind={kind} text={text} action={{ label: todo.label, href: addressOf(todo) }} />;
  }
  // Somebody has closed the sheet for a code. The same request opens it again.
  const label = needOf(error) !== undefined ? 'Go on' : mayPass(error) ? 'Try again' : undefined;
  return (
    <Note kind={kind} text={text} {...(again && label && { action: { label, onTap: again } })} />
  );
}
