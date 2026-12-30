import type { Side } from './side.ts';

/**
 * Testing mode (docs/DECISIONS.md, D73): an admin uses the app as a test buyer or a test seller. They go on with their own
 * sign-in, and each request says in its address who they are. The test world is one of its own on the server, and what it
 * keeps on this phone is in a room of its own.
 *
 * A page belongs to one person and one world for as long as it lives. So the record is read once, and whoever changes it
 * loads a new page. A late answer or a late tap of the old page still belongs to the world that it shows.
 *
 * Every phone loads this file with the first page, so what only a tester needs is in parts/Testing.tsx and offline/room.ts.
 */
export interface Testing {
  /** The admin whose sign-in it is. */
  by: string;
  /** Which of the two they are now. */
  side: Side;
  /** The ids of the two. */
  buyer: string;
  seller: string;
  /** For an invite to the team of a shop. Nobody could guess it. */
  buyerEmail: string;
  since: number;
}

const KEY = 'testing';
const LONGEST_MS = 12 * 60 * 60_000;

/** As it was when this page began. undefined: nobody has asked yet. */
let text: string | null | undefined;
let present: Testing | undefined;

/** Undefined for everybody who uses the app as themselves. Not for the web server, which knows nobody. */
export function testing(): Testing | undefined {
  if (text !== undefined) return present;
  try {
    text = localStorage.getItem(KEY);
    const found = JSON.parse(text ?? '{}') as Testing;
    const session = JSON.parse(localStorage.getItem('session') ?? '{}') as { userId?: string };
    // Also when somebody has set the clock of the phone back.
    const isYoung = Math.abs(Date.now() - found.since) < LONGEST_MS;
    // The address of real news has #own behind it, whether Safari opens it (packages/providers/src/push.ts) or openNews()
    // of our service worker.
    if (isYoung && found.by === session.userId && location.hash !== '#own') present = found;
  } catch {
    text ??= null; // it is nothing that we have written
  }
  return present;
}

/** The name of something that this phone keeps. While testing it is in the room of the test world. */
export const inRoom = (name: string): string => (testing() ? `testing-${name}` : name);

/** Their own sign-in, as the rest of the app may see it. When that of the admin is gone, nobody is there. */
export function asTester<T extends { userId: string }>(session: T): T | undefined {
  const now = testing();
  if (now === undefined) return session;
  return session.userId === now.by ? { ...session, userId: now[now.side] } : undefined;
}

/** Whether this page shows another world by now: another tab has changed it, or Safari has kept the page. */
export const hasMoved = (): boolean => text !== undefined && localStorage.getItem(KEY) !== text;

/** Open another page right after it, see above. */
export function write(next: Testing | undefined): void {
  const written = next === undefined ? null : JSON.stringify(next);
  if (written === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, written);
  text = written;
}

/** The dashboard says that it is over, when nobody has asked for it. */
export function endTesting(path = '/admin?testing=over'): void {
  write(undefined);
  location.replace(path);
}

/** Opens the next page. The bar makes it wait until this person has sent what they can (parts/Testing.tsx). For run(). */
let leave = (open: () => void): unknown => open();
export const setLeave = (next: typeof leave): void => {
  leave = next;
};
export const stopTesting = (path = '/admin') => leave(() => endTesting(path));
