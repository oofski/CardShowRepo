'use client';
import { useEffect, useRef } from 'react';

import { mayPass } from '../../api/repeat.ts';
import type { Asked } from '../../api/use-answer.ts';
import { Old } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';

/** An answer has come, or none does for now. */
export const isSettled = ({ data, error }: Asked<unknown>) => data !== undefined || error !== null;

/** One line for all that did not come, with one way to try again. What is there stays. */
export function Problems({ all }: { all: readonly Asked<unknown>[] }) {
  useComeBack(all);
  const missing = all.filter(({ data, error }) => error !== null && data === undefined);
  const [first] = missing;
  if (first !== undefined) {
    const again = () => {
      for (const { reload } of missing) reload();
    };
    return <Refused by={first} {...(first.error && mayPass(first.error) && { onAgain: again })} />;
  }
  const old = all.find(({ isOld }) => isOld);
  return old ? <Old by={old} /> : null;
}

const isLost = ({ error }: Asked<unknown>) => error?.code === 'offline';

/**
 * As soon as any part has a new answer, there is a connection, and what was lost is asked for once more. Only what waits looks
 * again by itself, and the page would say "No connection" above it. In a hall the phone often does not notice that itself.
 * Once: what fails again although others come has another reason, and the page must not flicker.
 */
function useComeBack(all: readonly Asked<unknown>[]): void {
  const lastAnswer = useRef(0);
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const answeredAt = Math.max(...all.map(({ loadedAt }) => loadedAt));
    const isNew = answeredAt > lastAnswer.current;
    lastAnswer.current = answeredAt;
    for (const one of all) {
      if (!isLost(one)) {
        if (one.data !== undefined) tried.current.delete(one.route);
      } else if (isNew && !tried.current.has(one.route)) {
        tried.current.add(one.route);
        one.reload();
      }
    }
  });
}
