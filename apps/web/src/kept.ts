import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { signedInId } from './auth/session.ts';

/**
 * Small things that stay on this phone. What belongs to a person is kept under u:<userId>: and is gone when they sign
 * out, see leave.ts. What belongs to the phone is kept under phone: and stays, so nothing private may go there.
 */
const ofPerson = (userId: string, name: string) => `u:${userId}:${name}`;
const ofPhone = (name: string) => `phone:${name}`;

const CHANGED = 'kept';

/** What the phone did not take, because it is full. The app goes on with it until its page loads again. */
const notKept = new Map<string, string>();
const readText = (key: string): string | null => notKept.get(key) ?? localStorage.getItem(key);

export function readKept<T>(key: string): T | undefined {
  const found = readText(key);
  // Whoever reads a key also writes it, and says which type it has.
  return found === null ? undefined : (JSON.parse(found) as T);
}

export function writeKept(key: string, value: unknown): void {
  notKept.delete(key);
  if (value === undefined) localStorage.removeItem(key);
  else {
    const text = JSON.stringify(value);
    try {
      localStorage.setItem(key, text);
    } catch {
      notKept.set(key, text);
    }
  }
  dispatchEvent(new Event(CHANGED));
}

/** The same for whoever is signed in. Nothing is kept for a stranger. */
export function readOwn<T>(name: string): T | undefined {
  const userId = signedInId();
  return userId === undefined ? undefined : readKept<T>(ofPerson(userId, name));
}

export function writeOwn(name: string, value: unknown): void {
  const userId = signedInId();
  if (userId !== undefined) writeKept(ofPerson(userId, name), value);
}

/**
 * The version of the API that last added something to me, the settings or the inventory without which the app breaks at
 * its start. An answer from before it counts as none. Raise it only for that: a new version of the app comes in the
 * background, and whoever opens it for the first time in a hall without reception would stand there without their cards.
 * So better let the app live without what is new, as it does without termsAgreed.
 */
export const KEPT_SINCE = '1.1.0';

/** What the API has said last, so that the app knows it without a connection. */
interface KeptAnswer<T> {
  api: string;
  answer: T;
}
const answerOf = <T>(kept: KeptAnswer<T> | undefined) =>
  kept?.api === KEPT_SINCE ? kept.answer : undefined;
const withVersion = (answer: unknown) =>
  answer === undefined ? undefined : { api: KEPT_SINCE, answer };

const SETTINGS = 'settings';
const ME = 'me';
/** Which cards the copy in src/offline has. Without it that copy counts as none. */
const COPY = 'copy';

export const readSettings = <T>(): T | undefined => answerOf(readKept<KeptAnswer<T>>(SETTINGS));
export const writeSettings = (answer: unknown): void => writeKept(SETTINGS, withVersion(answer));
export const readMe = <T>(): T | undefined => answerOf(readOwn<KeptAnswer<T>>(ME));
export const writeMe = (answer: unknown): void => writeOwn(ME, withVersion(answer));
export const readCopied = <T>(): T | undefined => answerOf(readOwn<KeptAnswer<T>>(COPY));
export const writeCopied = (answer: unknown): void => writeOwn(COPY, withVersion(answer));

/** For a page that breaks at each start. What somebody has typed or saved stays. */
export function forgetAnswers(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === SETTINGS || /^u:[^:]+:(me|copy)$/.test(key)) localStorage.removeItem(key);
  }
}

function subscribe(listener: () => void): () => void {
  addEventListener(CHANGED, listener); // in this tab
  addEventListener('storage', listener); // in the others
  return () => {
    removeEventListener(CHANGED, listener);
    removeEventListener('storage', listener);
  };
}

function useKept<T>(key: string | undefined, first: T): [T, (value: T | undefined) => void] {
  const text = useSyncExternalStore(
    subscribe,
    () => (key === undefined ? null : readText(key)),
    () => null,
  );
  const value = useMemo(() => (text === null ? first : (JSON.parse(text) as T)), [text, first]);
  const set = useCallback(
    (next: T | undefined) => {
      if (key !== undefined) writeKept(key, next);
    },
    [key],
  );
  return [value, set];
}

/** A choice or a draft of whoever is signed in, such as 'last-visibility'. `first` as long as there is none. */
export function useOwn<T>(name: string, first: T): [T, (value: T | undefined) => void] {
  const userId = useSyncExternalStore(subscribe, signedInId, () => undefined);
  return useKept(userId === undefined ? undefined : ofPerson(userId, name), first);
}

/** Something about this phone, such as the show that it is at. It stays when somebody signs out. */
export function usePhone<T>(name: string, first: T): [T, (value: T | undefined) => void] {
  return useKept(ofPhone(name), first);
}

/** Deletes what belongs to other people than this one. */
export function forgetOthers(userId: string | undefined): void {
  const mine = userId === undefined ? undefined : ofPerson(userId, '');
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('u:') && (mine === undefined || !key.startsWith(mine))) {
      localStorage.removeItem(key);
    }
  }
}
