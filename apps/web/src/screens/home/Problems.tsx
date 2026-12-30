'use client';
import { mayPass } from '../../api/repeat.ts';
import type { Asked } from '../../api/use-answer.ts';
import { Old } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';

/** One line for all that did not come, with one way to try again. What is there stays. */
export function Problems({ all }: { all: readonly Asked<unknown>[] }) {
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
