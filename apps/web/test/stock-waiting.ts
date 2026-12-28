// What waits on a phone, looked at and put there from outside. The scan page keeps new cards and photos in the same way.
import { randomInt, randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';
import sharp from 'sharp';

import type { AddEntry, Entry, PhotoEntry, SaleEntry } from '../src/offline/entries.ts';

/** Somebody of test/app/person.ts. */
type Person = { id: string; sellerId: string };

/** Everything in one store of the databases on this phone. */
export const readStore = <T>(page: Page, database: 'waiting' | 'copy', store: string) =>
  page.evaluate(
    ([name, from]) =>
      new Promise<unknown[]>((resolve) => {
        const request = indexedDB.open(name);
        request.onupgradeneeded = () => request.transaction?.abort(); // the app makes it, and not we
        request.onerror = () => resolve([]);
        request.onsuccess = () => {
          const found = request.result.transaction(from).objectStore(from).getAll();
          found.onsuccess = () => {
            resolve(found.result);
            request.result.close();
          };
        };
      }),
    [database, store] as const,
  ) as Promise<T[]>; // the app has written it

export const readEntries = (page: Page) => readStore<Entry>(page, 'waiting', 'entries');

/** Keeps entries as the app does, and tells the app about them. The bytes of a photo come as a list of numbers. */
export async function keepOn(
  page: Page,
  entries: readonly Entry[],
  photo: readonly number[] = [],
): Promise<void> {
  await page.evaluate(
    async ([rows, bytes]) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('waiting', 1);
        request.onerror = () => reject(request.error ?? new Error('Not opened'));
        request.onupgradeneeded = () => {
          for (const store of ['entries', 'files']) {
            request.result.createObjectStore(store, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => resolve(request.result);
      });
      await new Promise((resolve) => {
        const work = database.transaction(['entries', 'files'], 'readwrite', {
          durability: 'strict',
        });
        for (const row of rows) {
          work.objectStore('entries').put(row);
          if (row.kind !== 'photo') continue;
          work.objectStore('files').put({ id: row.id, bytes: new Uint8Array(bytes).buffer });
        }
        work.oncomplete = resolve;
      });
      database.close();
      new BroadcastChannel('waiting').postMessage('changed');
    },
    [entries, photo] as const,
  );
}

let made = 0;
const common = ({ id, sellerId }: Person, title: string) => {
  made += 1;
  return {
    id: randomUUID(),
    userId: id,
    sellerId,
    madeAt: new Date(Date.now() - 1e6 + made).toISOString(), // each a little later than the one before
    title,
    state: 'waiting' as const,
    isUnclear: false,
    tries: 0,
  };
};

/** A slab that was scanned. */
export function slabOf(person: Person, more: AddEntry['body'] = {}): AddEntry {
  const certNumber = String(randomInt(1e7, 1e8));
  const slab = { grader: 'PSA' as const, certNumber, grade: '9' };
  return {
    ...common(person, `PSA ${certNumber}`),
    kind: 'add',
    body: { slab, priceCents: 42_000, ...more },
  };
}
export const saleOf = (
  person: Person,
  item: SaleEntry['item'],
  { title = 'A card', ...body }: Partial<SaleEntry['body']> & { title?: string } = {},
): SaleEntry => ({
  ...common(person, title),
  kind: 'sale',
  item,
  body: { priceCents: 38_000, showId: null, soldAt: new Date().toISOString(), ...body },
});
export const photoOf = (
  person: Person,
  item: PhotoEntry['item'],
  side: PhotoEntry['side'],
  bytes: number,
): PhotoEntry => ({
  ...common(person, 'A card'),
  kind: 'photo',
  item,
  side,
  contentType: 'image/jpeg',
  bytes,
});

/** A photo that the worker can read, as the numbers of its bytes. */
export const takePhoto = async (): Promise<number[]> => [
  ...(await sharp({ create: { width: 900, height: 1_300, channels: 3, background: '#1d4ed8' } })
    .jpeg()
    .toBuffer()),
];
