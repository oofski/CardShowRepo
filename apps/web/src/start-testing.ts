import type { ask } from './parts/ask.tsx';
import type { hasUnsaved } from './unsaved.ts';
import type { Testing, write } from './world.ts';

// What the dashboard and the bar of the test world share. Like the bar (parts/Testing.tsx) it imports nothing of the first
// page, and gets it from there.

export interface Unsaved {
  ask: typeof ask;
  hasUnsaved: typeof hasUnsaved;
}

/** Opens the app as one of the two test people (../world.ts). */
export function startTesting(next: Testing, set: typeof write): void {
  // A test buyer who gets a shop stays a buyer until they choose, or they would sell below a bar that says "buyer".
  localStorage.setItem(`testing-u:${next[next.side]}:side`, JSON.stringify(next.side));
  set(next);
  location.replace(next.side === 'buyer' ? '/cards' : '/inventory');
}

/** Every tab can have a question of its own, and only one at a time. */
let isAsked = false;
/**
 * Before this page ends, because what somebody has typed and not saved ends with it. false: they stay.
 *
 * @param why when they have not asked for it here
 */
export async function mayGo({ ask, hasUnsaved }: Unsaved, why = ''): Promise<boolean> {
  if (!hasUnsaved()) return true;
  if (isAsked) return false;
  isAsked = true;
  const isSure = await ask({
    title: 'You have not saved what you typed.',
    text: `${why}Save it first, or go on without it.`,
    yes: 'Go on',
    no: 'Stay',
    careful: true,
  });
  isAsked = false;
  return isSure;
}
/** Testing has begun or ended in another tab, and this page belongs to the world of before. */
export const mayFollow = (unsaved: Unsaved): Promise<boolean> =>
  mayGo(unsaved, 'Testing has begun or ended in another tab. ');
