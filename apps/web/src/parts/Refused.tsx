'use client';
import type { ApiError, Route } from '../api/call.ts';
import { needOf } from '../api/needs.ts';
import { refusalText, waitText } from '../api/refusals.ts';
import { mayPass } from '../api/repeat.ts';
import { stepFor } from '../auth/steps.ts';
import { Note } from './Note.tsx';
import { useSecondsLeft } from './TimeLeft.tsx';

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
  if (!error) return null;
  if (goesOnAt !== undefined) return <Note kind="info" text={waitText(error, seconds)} />;
  // The fields say it themselves, see problemsOf().
  if (error.code === 'invalid_request' && error.details?.length) return null;
  const { text, todo } = refusalText(route, error, values);
  const again = onAgain ?? reload;
  if (todo !== undefined) {
    const { label, href } = todo;
    const isStep = href === '/sign-in' || href === '/welcome';
    const here = location.pathname + location.search;
    const action = { label, href: isStep ? stepFor(href, here) : href };
    return <Note kind="bad" text={text} action={action} />;
  }
  // Somebody has closed the sheet for a code. The same request opens it again.
  const label = needOf(error) !== undefined ? 'Go on' : mayPass(error) ? 'Try again' : undefined;
  return (
    <Note kind="bad" text={text} {...(again && label && { action: { label, onTap: again } })} />
  );
}
