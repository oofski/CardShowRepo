import { useSyncExternalStore } from 'react';

import { presentClock } from '../api/clock.ts';
import { signedInId } from '../auth/session.ts';
import { run } from '../run.ts';
import { addedAgain, again, changed, type Entry, kept } from './entries.ts';
import { sendNow } from './sender.ts';
import {
  change,
  isFull,
  presentEntries,
  presentReading,
  readEntries,
  type Reading,
  subscribe,
} from './store.ts';

export { holdBack, sendNow } from './sender.ts';

/**
 * Keeps something until it is sent. Resolves when it is on the disk, so only then say "Saved on this phone". Rejects
 * when this phone cannot keep it, and then the person has to know at once. The bytes are the file of a photo.
 */
export async function keep(entry: Entry, bytes?: ArrayBuffer): Promise<void> {
  const { ahead, isSure } = presentClock();
  const timed = entry.kind === 'sale' && !isSure ? { ...entry, ahead } : entry;
  await change((all) => kept(all, timed), bytes && { id: entry.id, bytes });
  run(sendNow);
  // Otherwise the phone may delete all of it when it needs room. Some browsers ask the person, so only once.
  if (!isAsked) (async () => navigator.storage.persist())().catch(() => {});
  isAsked = true;
}
let isAsked = false;

/** false: a request is under way or has no answer yet, so it is too late to change or delete it. */
export async function changeEntry(
  id: string,
  how: ((entry: Entry) => Entry) | 'delete',
): Promise<boolean> {
  return (await change((all) => changed(all, id, how))) !== undefined;
}

/** Sends something again that was stuck. Also when nobody knows whether it was saved, because it is the same request. */
export async function tryAgain(id: string): Promise<void> {
  await change((all) => {
    const entry = all.find((one) => one.id === id && one.state === 'stuck');
    return entry && { put: [again(entry)] };
  });
}

/** For a sale whose card somebody has deleted meanwhile. */
export async function addAgain(saleId: string): Promise<void> {
  await change((all) => addedAgain(all, saleId, crypto.randomUUID()));
}

/** As it is as soon as the API has answered, and after `ms` at the latest. Look at its state. */
export function whenDone(id: string, ms: number): Promise<Entry> {
  return new Promise((resolve, reject) => {
    const find = () => presentEntries().find((one) => one.id === id);
    const end = () => {
      unsubscribe();
      clearTimeout(timer);
      const entry = find();
      if (entry === undefined) reject(new Error('This entry was deleted'));
      else resolve(entry);
    };
    const timer = setTimeout(end, ms);
    const isWaiting = () => find()?.state === 'waiting';
    const unsubscribe = subscribe(() => {
      if (!isWaiting()) end();
    });
    if (!isWaiting()) end();
  });
}

let own: { of: string | undefined; from: readonly Entry[]; entries: readonly Entry[] } = {
  of: undefined,
  from: [],
  entries: [],
};
/** Only of whoever is signed in now, also for the moment in which somebody else has just signed in. */
function ownEntries(): readonly Entry[] {
  const [of, from] = [signedInId(), presentEntries()];
  if (own.of !== of || own.from !== from) {
    own = { of, from, entries: from.filter(({ userId }) => userId === of) };
  }
  return own.entries;
}
const NOTHING: readonly Entry[] = [];

/** What was sent today, too, with state "done". Only of whoever is signed in. */
export const useWaiting = (): readonly Entry[] =>
  useSyncExternalStore(subscribe, ownEntries, () => NOTHING);

/** Whether useWaiting() has all of it. */
export const useReading = (): Reading =>
  useSyncExternalStore(subscribe, presentReading, () => 'not yet');

/** Whether this phone has no room for anything new. It only knows that when it could not write something down. */
export const useIsFull = (): boolean => useSyncExternalStore(subscribe, isFull, () => false);

/** Whether something of somebody else waits on this phone. Say no more about it than that. */
export const useOthersWait = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => presentEntries().some((one) => one.state !== 'done' && one.userId !== signedInId()),
    () => false,
  );

/**
 * What is not sent yet of this person. For the question at the sign-out. When this phone cannot read it, it is nothing:
 * that must not keep anybody from signing out, and what waits stays where it is.
 */
export async function readUnsent(userId: string): Promise<Entry[]> {
  const all = await readEntries().catch(() => []);
  return all.filter((entry) => entry.userId === userId && entry.state !== 'done');
}

/** For a sign-out: deletes what other people than this one have sent. What they have not sent stays. */
export async function forgetSent(exceptFor: string | undefined): Promise<void> {
  await change((all) => {
    const sent = all.filter((entry) => entry.state === 'done' && entry.userId !== exceptFor);
    return sent.length === 0 ? undefined : { drop: sent.map(({ id }) => id) };
  });
}
