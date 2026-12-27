import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Message } from '../../api/schema.ts';

/** So near to the end somebody reads what is new, and not what was before. */
const NEAR_PX = 120;
const page = () => document.documentElement;
export const goToEnd = () => scrollTo(0, page().scrollHeight);

/**
 * Where somebody is in a conversation. It begins at its end, stays there when something new comes, and stays at the
 * same message when older ones appear above it. Safari does not do the last one by itself.
 *
 * @param typed what stands in the field below, which grows with it.
 * @returns whether there is something new that this person does not see yet.
 */
export function usePlace(messages: readonly Message[], typed: string): boolean {
  const before = useRef<{ first: number; last: number; height: number }>(undefined);
  const [isBehind, setBehind] = useState(false);
  const [first, last] = [messages[0]?.number ?? 0, messages.at(-1)?.number ?? 0];

  useLayoutEffect(() => {
    const was = before.current;
    const height = page().scrollHeight;
    if (was !== undefined) {
      if (first < was.first) scrollBy(0, height - was.height);
      else if (was.height - scrollY - innerHeight < NEAR_PX) goToEnd();
      else if (last > was.last) setBehind(true);
    }
    before.current = { first, last, height: page().scrollHeight };
  }, [first, last, typed]);

  useEffect(() => {
    goToEnd(); // after the app has gone to the top of the new page
  }, []);

  useEffect(() => {
    const look = () => {
      if (page().scrollHeight - scrollY - innerHeight < NEAR_PX) setBehind(false);
    };
    addEventListener('scroll', look, { passive: true });
    return () => removeEventListener('scroll', look);
  }, []);
  return isBehind;
}

/**
 * The keyboard of an iPhone lies on top of the page and does not make it smaller. This tells the page how much of it is
 * covered, as --keyboard. On Android the page gets smaller by itself (layout.tsx), and it is 0.
 */
export function useKeyboard(target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = globalThis.visualViewport;
    const frame = target.current?.closest<HTMLElement>('.frame');
    if (!view || !frame) return;
    const look = () => {
      // Somebody who has made the page larger with two fingers sees less of it, too.
      const covered = view.scale > 1 ? 0 : page().clientHeight - view.height - view.offsetTop;
      const isAtEnd = page().scrollHeight - scrollY - innerHeight < NEAR_PX;
      frame.style.setProperty('--keyboard', `${Math.max(0, Math.round(covered))}px`);
      if (isAtEnd) goToEnd();
    };
    look();
    view.addEventListener('resize', look);
    view.addEventListener('scroll', look);
    return () => {
      view.removeEventListener('resize', look);
      view.removeEventListener('scroll', look);
    };
  }, [target]);
}
