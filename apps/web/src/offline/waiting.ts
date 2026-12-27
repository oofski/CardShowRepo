import { useSyncExternalStore } from 'react';

import type { Entry } from './entries.ts';

// Not built yet: this one only keeps things until the page is loaded again, and sends nothing.
let entries: readonly Entry[] = [];
const listeners = new Set<() => void>();
function change(next: readonly Entry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

/** Resolves when it is on the disk. Only then say "Saved on this phone". The bytes are the file of a photo. */
export async function keep(entry: Entry, _bytes?: ArrayBuffer): Promise<void> {
  change([...entries, entry]);
}

/** false: a request is under way, so it is too late to change or delete it. */
export async function changeEntry(
  id: string,
  how: ((entry: Entry) => Entry) | 'delete',
): Promise<boolean> {
  const entry = entries.find((one) => one.id === id);
  if (entry === undefined || entry.isUnclear) return false;
  change(
    how === 'delete'
      ? entries.filter((one) => one !== entry)
      : entries.map((one) => (one === entry ? how(entry) : one)),
  );
  return true;
}

/** As it is as soon as the API has answered, and after `ms` at the latest. Look at its state. */
export async function whenDone(id: string, ms: number): Promise<Entry> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  const entry = entries.find((one) => one.id === id);
  if (entry === undefined) throw new Error('This entry was deleted');
  return entry;
}

/** Tries now, and resolves when nothing is left or nothing more can go out. */
export async function sendNow(): Promise<void> {}

/** What was sent today, too, with state "done". Only of whoever is signed in. */
export function useWaiting(): readonly Entry[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => entries,
    () => NOTHING,
  );
}
const NOTHING: readonly Entry[] = [];

/** What is not sent yet of this person. For the question at the sign-out. */
export async function readUnsent(userId: string): Promise<Entry[]> {
  return entries.filter((entry) => entry.userId === userId && entry.state !== 'done');
}

/** Whether something of somebody else waits on this phone. Say no more about it than that. */
export function useOthersWait(): boolean {
  return false;
}

/** For a sign-out: deletes what other people than this one have sent. What they have not sent stays. */
export async function forgetSent(exceptFor: string | undefined): Promise<void> {
  change(entries.filter((entry) => entry.state !== 'done' || entry.userId === exceptFor));
}
