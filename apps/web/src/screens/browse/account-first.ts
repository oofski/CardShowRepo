'use client';
import { useEffect, useEffectEvent } from 'react';

import { readSignIn, signInFirst, stepFor, takeWish, type Wish } from '../../auth/steps.ts';
import { useWho } from '../../person.tsx';
import { go } from '../../router.tsx';

const here = () => location.pathname + location.search;

/** For what needs an account. Somebody without one signs in, and comes back to this page and to what they wanted. */
export function useAccountFirst(): (work: () => void, wish?: Wish) => void {
  const { state } = useWho();
  return (work, wish) => {
    if (state !== 'nobody' && state !== 'no_account') work();
    else go(wish ? signInFirst(here(), wish) : stepFor('/sign-in', here()));
  };
}

/** What somebody wanted on this page before they signed in. `onWish` opens the sheet for it again, once it can. */
export function useWish(
  itemId: string | undefined,
  onWish: (wish: Exclude<Wish, { what: 'follow' }>) => void,
  isReady = true,
): void {
  const isIn = useWho().state === 'account';
  const open = useEffectEvent(onWish);
  useEffect(() => {
    // They can have gone somewhere else meanwhile.
    if (!isIn || !isReady || readSignIn()?.next !== here()) return;
    const wish =
      takeWish('offer', itemId) ?? takeWish('message', itemId) ?? takeWish('want', itemId);
    if (wish !== undefined) open(wish);
  }, [isIn, isReady, itemId]);
}
