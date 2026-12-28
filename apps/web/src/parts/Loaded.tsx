'use client';
import { type ReactNode, useEffect, useState } from 'react';

import { mayPass } from '../api/repeat.ts';
import type { Asked } from '../api/use-answer.ts';
import { timeText } from '../text/times.ts';
import { Button } from './Button.tsx';
import { Refused } from './Refused.tsx';

interface LoadingProps {
  /** What will be there, so that the page does not jump. */
  shapes?: 'tiles' | 'rows' | 'page';
  onAgain?: () => unknown;
}

const COUNTS = { tiles: 6, rows: 5, page: 3 };
/** Then a word is better than grey shapes. */
const LONG_MS = 8_000;
export const TOO_LONG = 'This takes long. The Wi-Fi may be full.';

/** Nothing for a moment, then grey shapes, and after a while a word. */
export function Loading({ shapes = 'rows', onAgain }: LoadingProps) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    if (isLong) return;
    const timer = setTimeout(() => setLong(true), LONG_MS);
    return () => clearTimeout(timer);
  }, [isLong]);
  const again = () => {
    setLong(false); // so that something happens after the tap
    onAgain?.();
  };
  return (
    <div>
      <div role="status" className="stack tight">
        {isLong ? <p>{TOO_LONG}</p> : <p className="sr">Loading</p>}
        {isLong && onAgain && <Button onTap={again}>Try again</Button>}
      </div>
      <div className={`shapes ${shapes === 'tiles' ? 'grid' : 'stack'}`} aria-hidden="true">
        {Array.from({ length: COUNTS[shapes] }, (_, index) => (
          <div key={index} className={`shape ${shapes}`} />
        ))}
      </div>
    </div>
  );
}

interface LoadedProps<T> extends LoadingProps {
  /** What useAnswer() or useList() gave. */
  by: Asked<T>;
  children: (data: T) => ReactNode;
  /** For words in the text of a refusal. */
  values?: Record<string, string | number | undefined>;
}

/** Shows an answer: while it is on its way, when it did not come, and when it is from before the connection was lost. */
export function Loaded<T>({ by, shapes, values, children }: LoadedProps<T>) {
  const { data, error } = by;
  // What was there before goes when the API says that it is not there any more.
  if (error !== null && (data === undefined || !mayPass(error))) {
    return <Refused by={by} {...(values && { values })} />;
  }
  if (data === undefined) return <Loading {...(shapes && { shapes })} onAgain={by.reload} />;
  return (
    <>
      {by.isOld && <Old by={by} />}
      {children(data)}
    </>
  );
}

/** For what is kept on the phone, too. */
export function Old({
  by,
}: {
  by: Pick<Asked<unknown>, 'error' | 'loadedAt' | 'isLoading' | 'reload'>;
}) {
  const { error, loadedAt, isLoading, reload } = by;
  return (
    <div className="old">
      <p role="status">
        {error?.code === 'offline' ? 'No connection.' : 'This did not load again.'} This is how it
        was at {timeText(loadedAt)}.
      </p>
      <Button isBusy={isLoading} onTap={reload}>
        Try again
      </Button>
    </div>
  );
}
