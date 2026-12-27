import { vi } from 'vitest';

import { ApiError, type Call, type Route } from '../src/api/call.ts';
import type { AddEntry, PhotoEntry, SaleEntry } from '../src/offline/entries.ts';
import { pretendBrowser } from './browser.ts';

/** What is on the disk of the phone, by database and store. Two copies of a module, as two tabs have them, share it. */
export const disk = new Map<string, Map<string, { id: string }>>();
/**
 * `isFull`: nothing can be saved any more. `isAsleep`: nothing can be read yet. `afterRead`: happens once,
 * after the next time that everything is read. `ApiError`: that of the tab that was opened last.
 */
export const phone = {
  isFull: false,
  isAsleep: false,
  afterRead: undefined as (() => void) | undefined,
  ApiError,
};

const tableOf = (name: string) => {
  const found = disk.get(name) ?? new Map<string, { id: string }>();
  disk.set(name, found);
  return found;
};
let queue: Promise<unknown> = Promise.resolve();

/** In place of src/offline/database.ts, which stock.spec.ts tries in a browser. One change after the other, as there. */
export const fakeDatabase = {
  openDatabase: async () => ({}),
  keepOpen: () => (work: (database: object) => Promise<unknown>) => work({}),
  readAll: async (_from: object, store: string) => {
    if (phone.isAsleep) throw new Error('The database did not open');
    const found = structuredClone([...tableOf(store).values()]);
    const { afterRead } = phone;
    phone.afterRead = undefined;
    afterRead?.();
    return found;
  },
  readOne: async (_from: object, store: string, id: string) =>
    structuredClone(tableOf(store).get(id)),
  write: (_database: object, _stores: unknown, work: (transaction: object) => unknown) => {
    const run = async () => {
      if (phone.isFull) throw new DOMException('No room', 'QuotaExceededError');
      await work({
        objectStore: (store: string) => ({
          put: (row: { id: string }) => tableOf(store).set(row.id, structuredClone(row)),
          delete: (id: string) => tableOf(store).delete(id),
          clear: () => tableOf(store).clear(),
        }),
      });
    };
    const mine = queue.then(run);
    queue = mine.catch(() => {});
    return mine;
  },
};

/** A phone on which nobody has used the app yet. `userId` is signed in. */
export function newPhone(userId: string): void {
  disk.clear();
  Object.assign(phone, { isFull: false, isAsleep: false, afterRead: undefined });
  pretendBrowser({ session: JSON.stringify({ userId }) });
  type Hear = (event: { data: unknown }) => void;
  const channels: { name: string; hear?: Hear }[] = [];
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      readonly #own: { name: string; hear?: Hear };
      constructor(name: string) {
        this.#own = { name };
        channels.push(this.#own);
      }
      addEventListener(_type: string, hear: Hear) {
        this.#own.hear = hear;
      }
      postMessage(data: unknown) {
        for (const other of channels) {
          if (other === this.#own || other.name !== this.#own.name) continue;
          const copy = { data: structuredClone(data) };
          queueMicrotask(() => other.hear?.(copy));
        }
      }
    },
  );
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: { request: async (_name: string, _how: object, work: () => unknown) => work() },
    storage: { persist: async () => false },
  });
}

type Answers = Partial<Record<Route, (input: never, count: number) => unknown>>;

/** An API that says what a test wants, for the tab that was opened last. */
export function pretendApi(answers: Answers) {
  const { ApiError: OwnError } = phone;
  const asked: { route: Route; input: unknown }[] = [];
  const all: Answers = { 'GET /v1/settings': () => ({ onlinePayments: false }), ...answers };
  const call = (async (route: Route, input: unknown) => {
    asked.push({ route, input: structuredClone(input) });
    const answer = all[route];
    if (answer === undefined) throw new Error(`Nobody expects ${route}`);
    const result = await answer(input as never, asked.filter((one) => one.route === route).length);
    if (!(result instanceof Refusal)) return result;
    const body = result.code !== undefined && {
      code: result.code,
      message: 'Words',
      requestId: 'r',
    };
    throw new OwnError(route, result.status, body || {}, result.waitMs);
  }) as Call;
  return { call, asked, routes: () => asked.map(({ route }) => route) };
}

class Refusal {
  readonly status: number;
  readonly code: string | undefined;
  readonly waitMs: number | undefined;

  constructor(status: number, code?: string, waitMs?: number) {
    this.status = status;
    this.code = code;
    this.waitMs = waitMs;
  }
}
/** 0 = no answer at all. */
export const refusal = (...of: ConstructorParameters<typeof Refusal>) => new Refusal(...of);

let made = 0;
const common = (userId = 'sam') => {
  made += 1;
  return {
    id: `entry-${made}`,
    userId,
    sellerId: 'shop',
    madeAt: new Date(made * 1_000).toISOString(),
    title: 'Marcus Vale',
    state: 'waiting' as const,
    isUnclear: false,
    tries: 0,
  };
};
export const addOf = (more: Partial<AddEntry> = {}): AddEntry => ({
  ...common(),
  kind: 'add',
  body: { slab: { grader: 'PSA', certNumber: '12345678' }, priceCents: 42_000 },
  ...more,
});
export const saleOf = (item: SaleEntry['item'], more: Partial<SaleEntry> = {}): SaleEntry => ({
  ...common(),
  kind: 'sale',
  item,
  body: { priceCents: 38_000, showId: 'show', soldAt: '2026-12-27T18:00:00Z', offerId: 'offer' },
  ...more,
});
export const photoOf = (item: PhotoEntry['item'], more: Partial<PhotoEntry> = {}): PhotoEntry => ({
  ...common(),
  kind: 'photo',
  item,
  side: 'front',
  contentType: 'image/jpeg',
  bytes: 3,
  ...more,
});
