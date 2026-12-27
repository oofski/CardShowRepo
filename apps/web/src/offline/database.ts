/** The browser's own database, as promises. Only src/offline uses it. */
const answerTo = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('No answer from the database'));
  });

/** All stores have the key `id`. */
export function openDatabase(
  name: string,
  version: number,
  stores: readonly string[],
): Promise<IDBDatabase> {
  const request = indexedDB.open(name, version);
  request.onupgradeneeded = () => {
    for (const store of stores) {
      if (request.result.objectStoreNames.contains(store)) continue;
      request.result.createObjectStore(store, { keyPath: 'id' });
    }
  };
  return answerTo(request).then((database) => {
    // Another tab with a newer version must not wait for this one.
    database.onversionchange = () => database.close();
    return database;
  });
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

export const readAll = <T>(database: IDBDatabase, store: string): Promise<T[]> =>
  answerTo(database.transaction(store).objectStore(store).getAll() as IDBRequest<T[]>);

/** Of an open transaction, or a new one when it gets the database. */
export const readOne = <T>(
  from: IDBDatabase | IDBTransaction,
  store: string,
  id: string,
): Promise<T | undefined> => {
  const transaction = 'transaction' in from ? from.transaction(store) : from;
  return answerTo(transaction.objectStore(store).get(id) as IDBRequest<T | undefined>);
};
