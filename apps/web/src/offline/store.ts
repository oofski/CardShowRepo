import { keepOpen, readAll, readOne, write } from './database.ts';
import type { Change, Entry } from './entries.ts';

/**
 * Where everything is that this phone has not sent yet. Nobody else knows of it, so: never raise this number, never
 * delete this database and never rename a field. An app from last week has to be able to read it too.
 */
const withDatabase = keepOpen('waiting', 1, ['entries', 'files']);

/** An app that is newer than this one may keep other things in there. They are left alone. */
const KINDS = new Set<string>(['add', 'photo', 'sale'] satisfies Entry['kind'][]);
const known = (found: readonly Entry[]) =>
  found.filter(({ kind }) => KINDS.has(kind)).toSorted((a, b) => (a.madeAt < b.madeAt ? -1 : 1));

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
 * Changes entries in one step for all tabs: `work` gets all of them as they are on the disk, and nobody else can change
 * them meanwhile. Resolves when it is on the disk. Gives what `work` gave, and with nothing from it nothing is saved.
 */
export async function change<T extends Change>(
  work: (all: readonly Entry[]) => T | undefined,
  file?: { id: string; bytes: ArrayBuffer },
): Promise<T | undefined> {
  const result = await withDatabase(async (database) => {
    let made: T | undefined;
    await write(database, ['entries', 'files'], async (transaction) => {
      made = work(known(await readAll<Entry>(transaction, 'entries')));
      const [store, files] = [transaction.objectStore('entries'), transaction.objectStore('files')];
      for (const entry of made?.put ?? []) {
        store.put(entry);
        if (entry.state === 'done') files.delete(entry.id);
      }
      for (const id of made?.drop ?? []) {
        store.delete(id);
        files.delete(id);
      }
      if (made !== undefined && file !== undefined) files.put(file);
    });
    return made;
  });
  if (result === undefined) return undefined;
  channel?.postMessage('changed');
  await look().catch(() => {}); // it is saved, and that is what counts
  return result;
}
