import { keepOpen, readAll, readOne, write } from './database.ts';
import type { Change, Entry } from './entries.ts';

/**
 * Where everything is that this phone has not sent yet. Nobody else knows of it, so: never raise this number, never
 * delete this database and never rename a field. An app from last week has to be able to read it too.
 */
const withDatabase = keepOpen('waiting', 1, ['entries', 'files']);

/** An app that is newer than this one may keep other things in there. They are left alone. */
const KINDS = new Set<string>(['add', 'photo', 'sale'] satisfies Entry['kind'][]);
/** What remember() has. undefined: it is gone. */
const unsaved = new Map<string, Entry | undefined>();
function known(found: readonly Entry[]): Entry[] {
  const all = new Map<string, Entry | undefined>(found.map((entry) => [entry.id, entry]));
  for (const [id, entry] of unsaved) all.set(id, entry);
  return [...all.values()]
    .filter((entry) => entry !== undefined)
    .filter(({ kind }) => KINDS.has(kind))
    .toSorted((a, b) => (a.madeAt < b.madeAt ? -1 : 1));
}

let entries: readonly Entry[] = [];
const listeners = new Set<() => void>();
/** Tells the other tabs. Not made before somebody needs it: the web server reads this file too. */
let channel: BroadcastChannel | undefined;

/** As they are on the disk, the oldest first, of everybody who has used this phone. */
export const readEntries = async (): Promise<Entry[]> =>
  known(await withDatabase((database) => readAll<Entry>(database, 'entries')));

export const readFile = async (id: string): Promise<ArrayBuffer | undefined> =>
  (await withDatabase((database) => readOne<{ bytes: ArrayBuffer }>(database, 'files', id)))?.bytes;

/** Before it is 'done', an empty list means nothing. broken: this phone does not give it to us. We go on asking. */
export type Reading = 'not yet' | 'done' | 'broken';
let reading: Reading = 'not yet';
export const presentReading = (): Reading => reading;

const AGAIN_MS = 5_000;
let latest: Promise<void> | undefined;
let nextLook: ReturnType<typeof setTimeout> | undefined;

/** Reads them again for the page. A phone that does not answer is asked again: nothing goes out that nobody sees. */
export function look(): Promise<void> {
  clearTimeout(nextLook);
  const mine: Promise<void> = readEntries().then(
    (found) => {
      if (latest !== mine) return latest; // a later look knows more
      entries = found;
      tell('done');
      return undefined;
    },
    (error: unknown) => {
      if (latest === mine) nextLook = setTimeout(lookQuietly, AGAIN_MS);
      // What the page has known since an earlier look is still true.
      if (reading === 'not yet') tell('broken');
      throw error;
    },
  );
  latest = mine;
  return mine;
}
function tell(next: Reading): void {
  reading = next;
  for (const listener of listeners) listener();
}
/** Whoever wants to keep something hears it when the phone cannot. */
const lookQuietly = () => {
  look().catch(() => {});
};

/** As the page knows them. */
export const presentEntries = (): readonly Entry[] => entries;

export function subscribe(listener: () => void): () => void {
  if (channel === undefined) {
    channel = new BroadcastChannel('waiting');
    channel.addEventListener('message', lookQuietly);
    lookQuietly();
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * For what the sender finds out on a phone that has no room for it. It counts for this page, and goes to the disk with
 * the next change that does. A photo that has arrived leaves the disk at once: that needs no room, and makes some.
 */
export async function remember({ put = [], drop = [] }: Change): Promise<void> {
  for (const entry of put) unsaved.set(entry.id, entry);
  for (const id of drop) unsaved.set(id, undefined);
  entries = known(entries);
  tell(reading);
  const sent = put.filter(({ kind, state }) => kind === 'photo' && state === 'done');
  const gone = [...drop, ...sent.map(({ id }) => id)];
  await withDatabase((database) =>
    write(database, ['entries', 'files'], (transaction) => {
      for (const store of ['entries', 'files']) {
        for (const id of gone) transaction.objectStore(store).delete(id);
      }
    }),
  ).catch(() => {});
}

/** The phone could not write something down, so it has no room for anything new. */
export const isFull = (): boolean => unsaved.size > 0;

/**
 * Changes entries in one step for all tabs: `work` gets all of them as they are on the disk, and nobody else can change
 * them meanwhile. Resolves when it is on the disk. Gives what `work` gave, and with nothing from it nothing is saved.
 */
export async function change<T extends Change>(
  work: (all: readonly Entry[]) => T | undefined,
  file?: { id: string; bytes: ArrayBuffer },
): Promise<T | undefined> {
  let saved: [string, Entry | undefined][] = [];
  const result = await withDatabase(async (database) => {
    let made: T | undefined;
    await write(database, ['entries', 'files'], async (transaction) => {
      made = work(known(await readAll<Entry>(transaction, 'entries')));
      saved = [...unsaved];
      const [store, files] = [transaction.objectStore('entries'), transaction.objectStore('files')];
      for (const [id, entry] of [
        ...saved,
        ...(made?.put ?? []).map((one) => [one.id, one] as const),
        ...(made?.drop ?? []).map((one) => [one, undefined] as const),
      ]) {
        if (entry === undefined) store.delete(id);
        else store.put(entry);
        if (entry === undefined || entry.state === 'done') files.delete(id);
      }
      if (made !== undefined && file !== undefined) files.put(file);
    });
    return made;
  });
  // Something newer can have come in the meantime.
  for (const [id, entry] of saved) if (unsaved.get(id) === entry) unsaved.delete(id);
  if (result === undefined && saved.length === 0) return undefined;
  channel?.postMessage('changed');
  await look().catch(() => {}); // it is saved, and that is what counts
  return result;
}
