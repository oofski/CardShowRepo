import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { signedInId } from './auth/session.ts';

/**
 * Small things that stay on this phone. What belongs to a person is kept under u:<userId>: and is gone when they sign
 * out, see leave.ts. What belongs to the phone is kept under phone: and stays, so nothing private may go there.
 */
const ofPerson = (userId: string, name: string) => `u:${userId}:${name}`;
const ofPhone = (name: string) => `phone:${name}`;

const CHANGED = 'kept';

export function readKept<T>(key: string): T | undefined {
  const found = localStorage.getItem(key);
  // Whoever reads a key also writes it, and says which type it has.
  return found === null ? undefined : (JSON.parse(found) as T);
}

export function writeKept(key: string, value: unknown): void {
  if (value === undefined) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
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
    () => (key === undefined ? null : localStorage.getItem(key)),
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
