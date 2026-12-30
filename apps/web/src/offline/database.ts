import { inRoom } from '../world.ts';

/** The browser's own database, as promises. Only src/offline uses it. */
const answerTo = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('No answer from the database'));
  });

/** Some phones never answer, and then somebody has to know that nothing is kept. */
const LONGEST_MS = 5_000;

/** All stores have the key `id`. */
export function openDatabase(
  name: string,
  version: number,
  stores: readonly string[],
): Promise<IDBDatabase> {
  const request = indexedDB.open(inRoom(name), version);
  request.onupgradeneeded = () => {
    for (const store of stores) {
      if (request.result.objectStoreNames.contains(store)) continue;
      request.result.createObjectStore(store, { keyPath: 'id' });
    }
  };
  const opened = answerTo(request).then((database) => {
    // Another tab with a newer version must not wait for this one.
    database.onversionchange = () => database.close();
    return database;
  });
  const tooLate = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('The database did not open')), LONGEST_MS);
  });
  return Promise.race([opened, tooLate]);
}

/**
 * Keeps it open for the page. Phones close it while the app is away and do not always say so. Then nothing was done, and
 * a second try with a new connection works.
 */
export function keepOpen(...how: Parameters<typeof openDatabase>) {
  let opened: Promise<IDBDatabase> | undefined;
  return async function use<T>(work: (database: IDBDatabase) => Promise<T>): Promise<T> {
    const mine = (opened ??= openDatabase(...how));
    const forget = () => {
      if (opened === mine) opened = undefined;
    };
    mine.catch(forget);
    const database = await mine;
    try {
      return await work(database);
    } catch {
      forget();
      database.close();
      opened ??= openDatabase(...how);
      return work(await opened);
    }
  };
}

/**
 * All that `work` does is saved, or nothing. Resolves when it is on the disk, and before that nobody may be told
 * "saved". Inside of `work` only wait for this transaction, or the browser ends it.
 */
export function write(
  database: IDBDatabase,
  stores: string | string[],
  work: (transaction: IDBTransaction) => void | Promise<void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(stores, 'readwrite', { durability: 'strict' });
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Nothing was saved'));
    const run = async () => work(transaction);
    run().catch((error: unknown) => {
      reject(error instanceof Error ? error : new Error('Nothing was saved'));
      try {
        transaction.abort();
      } catch {
        // It has ended by itself, for example because the disk is full.
      }
    });
  });
}

/** In an open transaction, or in a new one when it gets the database. */
const storeOf = (from: IDBDatabase | IDBTransaction, store: string): IDBObjectStore =>
  ('transaction' in from ? from.transaction(store) : from).objectStore(store);

export const readAll = <T>(from: IDBDatabase | IDBTransaction, store: string): Promise<T[]> =>
  answerTo(storeOf(from, store).getAll() as IDBRequest<T[]>);

export const readOne = <T>(
  from: IDBDatabase | IDBTransaction,
  store: string,
  id: string,
): Promise<T | undefined> => answerTo(storeOf(from, store).get(id) as IDBRequest<T | undefined>);
