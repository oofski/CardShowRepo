import { vi } from 'vitest';

import { ApiError, type Call, type Route } from '../src/api/call.ts';
import type { AddEntry, PhotoEntry, SaleEntry } from '../src/offline/entries.ts';
import { pretendBrowser } from './browser.ts';

/** What is on the disk of the phone, by database and store. Two copies of a module, as two tabs have them, share it. */
export const disk = new Map<string, Map<string, { id: string }>>();
/**
 * `isFull`: nothing can be saved any more. `isAsleep`: nothing can be read yet. `writeMs`: each write takes that long.
 * `writesLeft`: then the battery is empty.
 * `rows`: so many were put on the disk. `afterRead`: happens once, after the next time that everything is read.
 * `ApiError`: that of the tab that was opened last.
 */
export const phone = {
  isFull: false,
  isAsleep: false,
  writeMs: 0,
  writesLeft: Infinity,
  rows: 0,
  afterRead: undefined as (() => void) | undefined,
  ApiError,
};

const tableOf = (name: string) => {
  const found = disk.get(name) ?? new Map<string, { id: string }>();
  disk.set(name, found);
  return found;
};
let queue: Promise<unknown> = Promise.resolve();

let starts = 0;
export function switchOn(): void {
  starts += 1;
  phone.writesLeft = Infinity;
}
/** Whether the phone is still on. What was under way when it went off stands still for ever. */
export function sinceThisStart(): () => boolean {
  const start = starts;
  return () => start === starts && phone.writesLeft > 0;
}
const never = new Promise<never>(() => {});

/** In place of src/offline/database.ts, which stock.spec.ts tries in a browser. One change after the other, as there. */
export const fakeDatabase = {
  openDatabase: async () => ({}),
  keepOpen: () => {
    const isOn = sinceThisStart();
    return (work: (database: object) => Promise<unknown>) => work({ isOn });
  },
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
  write: (
    { isOn }: { isOn: () => boolean },
    _stores: unknown,
    work: (transaction: object) => unknown,
  ) => {
    if (!isOn()) return never;
    phone.writesLeft -= 1;
    const run = async () => {
      if (phone.writeMs > 0) await new Promise((resolve) => setTimeout(resolve, phone.writeMs));
      const steps: (() => unknown)[] = [];
      await work({
        objectStore: (store: string) => ({
          put: (row: { id: string }) => {
            if (phone.isFull) throw new DOMException('No room', 'QuotaExceededError');
            const copy = structuredClone(row);
            steps.push(() => tableOf(store).set(copy.id, copy));
            phone.rows += 1;
          },
          delete: (id: string) => steps.push(() => tableOf(store).delete(id)),
          clear: () => steps.push(() => tableOf(store).clear()),
        }),
      });
      for (const step of steps) step(); // all of them, or none
    };
    const mine = queue.then(run);
    queue = mine.catch(() => {});
    return mine;
  },
};

/** A phone on which nobody has used the app yet. `userId` is signed in. */
export function newPhone(userId: string): void {
  disk.clear();
  queue = Promise.resolve();
  switchOn();
  Object.assign(phone, {
    isFull: false,
    isAsleep: false,
    writeMs: 0,
    rows: 0,
    afterRead: undefined,
  });
  const kept = pretendBrowser({ session: JSON.stringify({ userId }) });
  const { setItem } = Object.getPrototypeOf(kept) as Pick<Storage, 'setItem'>; // as browser.ts makes it
  Object.defineProperty(kept, 'setItem', {
    value: (key: string, value: string) => {
      if (phone.writesLeft > 0) setItem.call(kept, key, value); // or it is off
    },
  });
  type Hear = (event: { data: unknown }) => void;
  const channels: { name: string; hears: Set<Hear> }[] = [];
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      readonly #own: { name: string; hears: Set<Hear> };
      constructor(name: string) {
        this.#own = { name, hears: new Set() };
        channels.push(this.#own);
      }
      addEventListener(_type: string, hear: Hear) {
        this.#own.hears.add(hear);
      }
      removeEventListener(_type: string, hear: Hear) {
        this.#own.hears.delete(hear);
      }
      postMessage(data: unknown) {
        for (const other of channels) {
          if (other === this.#own || other.name !== this.#own.name) continue;
          const copy = { data: structuredClone(data) };
          queueMicrotask(() => {
            for (const hear of other.hears) hear(copy);
          });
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

/**
 * The storage of photos, which gets a file with XMLHttpRequest. Gives the addresses that it was asked for. `move` says how
 * many bytes are on their way, and `ended` calls back when the file is, also because the phone gives up what hangs.
 */
export function pretendStorage(
  answer: (
    url: string,
    count: number,
    move: (loaded: number) => void,
    ended: (hear: () => void) => void,
  ) => Response | 'nothing' | 'hangs' | Promise<Response | 'nothing' | 'hangs'>,
): string[] {
  const puts: string[] = [];
  vi.stubGlobal(
    'XMLHttpRequest',
    class extends EventTarget {
      readonly upload = new EventTarget();
      status = 0;
      responseText = '';
      #url = '';
      #isOver = false;
      open(_method: string, url: string) {
        this.#url = url;
      }
      setRequestHeader() {}
      send() {
        puts.push(this.#url);
        const move = (loaded: number) =>
          this.upload.dispatchEvent(Object.assign(new Event('progress'), { loaded }));
        const wait = async () => {
          const ended = (hear: () => void) => this.addEventListener('loadend', hear);
          const result = await answer(this.#url, puts.length, move, ended);
          if (result === 'hangs' || this.#isOver) return;
          if (result !== 'nothing') {
            this.responseText = await result.text();
            this.status = result.status;
          }
          this.abort();
        };
        wait().catch(() => this.abort());
      }
      abort() {
        if (this.#isOver) return;
        this.#isOver = true;
        this.dispatchEvent(new Event('loadend'));
      }
    },
  );
  return puts;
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
    throw new OwnError(route, result.status, body || {}, result.waitMs, result.isUndone);
  }) as Call;
  return { call, asked, routes: () => asked.map(({ route }) => route) };
}

class Refusal {
  readonly status: number;
  readonly code: string | undefined;
  readonly waitMs: number | undefined;
  readonly isUndone: boolean;

  constructor(status: number, code?: string, waitMs?: number, isUndone = false) {
    this.status = status;
    this.code = code;
    this.waitMs = waitMs;
    this.isUndone = isUndone;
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
