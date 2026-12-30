import { inRoom } from '../world.ts';
import { keepOpen, readAll, readOne, write } from './database.ts';
import type { Change, Entry } from './entries.ts';

/**
 * Where everything is that this phone has not sent yet. Nobody else knows of it, so: never raise this number, never
 * delete this database and never rename a field. An app from last week has to be able to read it too.
 */
const withDatabase = keepOpen('waiting', 1, ['entries', 'files']);

/** An app that is newer than this one may keep other things in there. They are left alone. */
const KINDS = new Set<string>(['add', 'photo', 'sale'] satisfies Entry['kind'][]);
/** See remember(). */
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
    channel = new BroadcastChannel(inRoom('waiting'));
    channel.addEventListener('message', lookQuietly);
    lookQuietly();
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** undefined: it goes. */
type Row = readonly [id: string, entry: Entry | undefined];
const rowsOf = ({ put = [], drop = [] }: Change): Row[] => [
  ...put.map((entry) => [entry.id, entry] as const),
  ...drop.map((id) => [id, undefined] as const),
];
function writeRows(transaction: IDBTransaction, rows: readonly Row[]): void {
  const [store, files] = [transaction.objectStore('entries'), transaction.objectStore('files')];
  for (const [id, entry] of rows) {
    if (entry === undefined) store.delete(id);
    else store.put(entry);
    if (entry === undefined || entry.state === 'done') files.delete(id);
  }
}
const save = (rows: readonly Row[]) =>
  withDatabase((database) =>
    write(database, ['entries', 'files'], (transaction) => writeRows(transaction, rows)),
  );

/**
 * For what a phone has no room for. It counts for this page until saveRemembered() finds room. A photo that has arrived
 * leaves the disk at once: that needs no room, and makes some.
 */
async function remember(change: Change): Promise<void> {
  const rows = rowsOf(change);
  for (const [id, entry] of rows) unsaved.set(id, entry);
  entries = known(entries);
  tell(reading);
  const gone = rows.filter(
    ([, entry]) => !entry || (entry.kind === 'photo' && entry.state === 'done'),
  );
  await save(gone.map(([id]) => [id, undefined])).catch(() => {});
}

/** What a person wanted to keep, and the phone did not take it. undefined: since then it has taken something. */
let refused: ReadonlySet<string> | undefined;
export const presentRefused = () => refused;
/** The phone could not write something down, so it has no room for anything new. */
export const isFull = (): boolean => refused !== undefined || unsaved.size > 0;

/** Rejects as long as the phone has no room. With nothing to write down it tries something as large as a sale. */
export async function saveRemembered(): Promise<void> {
  const rows = [...unsaved];
  await withDatabase((database) =>
    write(database, ['entries', 'files'], (transaction) => {
      writeRows(transaction, rows);
      if (rows.length > 0) return;
      const store = transaction.objectStore('entries');
      store.put({ id: 'try', text: ' '.repeat(1_000) });
      store.delete('try');
    }),
  );
  // Something newer can have come in the meantime.
  for (const [id, entry] of rows) if (unsaved.get(id) === entry) unsaved.delete(id);
  refused = undefined;
  channel?.postMessage('changed');
  tell(reading);
}

/**
 * Changes entries in one step for all tabs: `work` gets all of them as they are on the disk, and nobody else can change
 * them meanwhile. Resolves when it is on the disk. Gives what `work` gave, and with nothing from it nothing is saved.
 */
export async function change<T extends Change>(
  work: (all: readonly Entry[]) => T | undefined,
  file?: { id: string; bytes: ArrayBuffer },
): Promise<T | undefined> {
  let made: T | undefined;
  try {
    await withDatabase((database) =>
      write(database, ['entries', 'files'], async (transaction) => {
        made = work(known(await readAll<Entry>(transaction, 'entries')));
        if (made === undefined) return;
        writeRows(transaction, rowsOf(made));
        if (file !== undefined) transaction.objectStore('files').put(file);
      }),
    );
  } catch (error) {
    // Nothing to do with room when the phone could not even be read.
    if (made !== undefined) refused = new Set(made.put?.map(({ id }) => id));
    tell(reading);
    throw error;
  }
  if (made === undefined) return undefined;
  for (const [id] of rowsOf(made)) unsaved.delete(id);
  channel?.postMessage('changed');
  await look().catch(() => {}); // it is saved, and that is what counts
  return made;
}

/**
 * The same for what may be in the memory of the page alone: what the sender finds out, and "Try again". A phone that is
 * full must not keep anything from going out. It is the same request again when nobody has written down that it was sent,
 * and the photos that arrive make the room that is missing.
 */
export async function changeAnyway<T extends Change>(
  work: (all: readonly Entry[]) => T | undefined,
): Promise<T | undefined> {
  const before = refused;
  try {
    return await change(work);
  } catch {
    refused = before; // this one counts all the same
    const made = work(entries);
    if (made !== undefined) await remember(made);
    return made;
  }
}
