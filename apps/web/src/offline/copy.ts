import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { type Answer, ApiError, type Call } from '../api/call.ts';
import { repeat } from '../api/repeat.ts';
import { signedInId } from '../auth/session.ts';
import { readCopied, writeCopied } from '../kept.ts';
import { useShop } from '../person.tsx';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import { keepOpen, readAll, write } from './database.ts';

type FullItem = Answer<'GET /v1/items/{itemId}'>;
type FullPhoto = FullItem['photos'][number];

/** An own card without the links of its photos, which are good for an hour. Only the small one of the front stays. */
export type Item = Omit<FullItem, 'photos'> & {
  photos: (Pick<FullPhoto, 'id' | 'kind' | 'status' | 'problem' | 'certCheck'> & {
    thumbnail: string | null;
  })[];
};
/** Of an offer that the seller has accepted. */
export type Hold = Pick<
  Answer<'GET /v1/deals'>['deals'][number],
  'id' | 'itemId' | 'other' | 'amountCents' | 'channel' | 'hold'
>;
export type Table = Answer<'GET /v1/seller/booths'>['booths'][number];

/** What an owner paid is on their phone too, because they need it at the table. false leaves it out. */
const KEEPS_COST = true;
/** Raise it when something in here changes, and every phone loads its copy again. */
const SHAPE = 1;
const PAGE = 100;
const MOST_PAGES = 50;
const OLD_MS = 10 * 60_000;

/** All about the copy but its items, which are too many for localStorage. */
interface About {
  shape: number;
  sellerId: string;
  loadedAt: number;
  isWhole: boolean;
  holds: Hold[];
  tables: Table[];
}

export interface Copy extends Pick<About, 'holds' | 'tables' | 'isWhole'> {
  /** Unsold items of the chosen shop, the newest first. What waits on this phone is not laid over them. */
  items: readonly Item[];
  /** Milliseconds since 1970. 0 = nothing was ever loaded on this phone. */
  loadedAt: number;
  isLoading: boolean;
  /** Why the last try did not work. <Old by={copy} /> says it above the list. */
  error: ApiError | null;
  /** Loads it again, for example after already_sold. */
  reload: () => void;
}
type State = Omit<Copy, 'reload'>;

const NOTHING: State = {
  items: [],
  holds: [],
  tables: [],
  isWhole: true,
  loadedAt: 0,
  isLoading: false,
  error: null,
};

const withDatabase = keepOpen('copy', 1, ['items']);
const listeners = new Set<() => void>();
/** Tells the other tabs. Not made before somebody needs it: the web server reads this file too. */
let channel: BroadcastChannel | undefined;

/** Whose copy the page knows, and how it gets a new one. */
let source: { userId: string; sellerId: string; call: Call } | undefined;
let state = NOTHING;
/** Whether the page has what is on the disk. */
let isRead = false;
/** Own changes while a copy is being loaded. Some of its pages are from before them. */
let meanwhile = new Map<string, Item | undefined>();

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (channel === undefined) {
    channel = new BroadcastChannel('copy');
    channel.addEventListener('message', () => run(readKeptCopy));
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function short({ photos, costCents, ...item }: FullItem): Item {
  return {
    ...item,
    ...(KEEPS_COST && costCents !== undefined && { costCents }),
    photos: photos.map(({ id, kind, status, problem, certCheck, links }) => {
      const thumbnail = kind === 'front' ? (links?.thumbnail ?? null) : null;
      return { id, kind, status, problem, certCheck, thumbnail };
    }),
  };
}

/** As the API sends them. */
const newestFirst = (items: Iterable<Item>): Item[] =>
  [...items].toSorted((a, b) => (`${a.createdAt} ${a.id}` < `${b.createdAt} ${b.id}` ? 1 : -1));

/** What is on the phone, unless it is of another shop or of another version of the app. */
async function readKeptCopy(): Promise<void> {
  const mine = source;
  const about = readCopied<About>();
  if (about?.shape !== SHAPE || about.sellerId !== mine?.sellerId) return;
  const items = await withDatabase((database) => readAll<Item>(database, 'items'));
  const { holds, tables, isWhole, loadedAt } = about;
  if (source === mine) set({ items: newestFirst(items), holds, tables, isWhole, loadedAt });
}

/** Shows what is on the phone, and loads a new copy when that is old. */
export async function openCopy(call: Call, sellerId: string): Promise<void> {
  const userId = signedInId();
  if (userId === undefined) return;
  if (source?.userId !== userId || source.sellerId !== sellerId) {
    source = { userId, sellerId, call };
    state = NOTHING;
    isRead = false;
  }
  if (!isRead && !state.isLoading) {
    const mine = source;
    set({ isLoading: true });
    try {
      await readKeptCopy();
      if (source === mine) isRead = true;
    } catch {
      // Some phones need a moment. Without a connection there is nothing else.
      setTimeout(() => run(() => openCopy(call, sellerId)), 5_000);
    }
    if (source !== mine) return;
    set({ isLoading: false });
  }
  // Also when somebody has set the clock of the phone back.
  if (Math.abs(Date.now() - state.loadedAt) > OLD_MS) await load();
}

async function load(): Promise<void> {
  const mine = source;
  if (mine === undefined || state.isLoading) return;
  set({ isLoading: true });
  meanwhile = new Map();
  try {
    const next = await ask(mine, (first) => {
      // Somebody with a new phone and thousands of cards sees the first ones at once.
      if (source === mine && state.loadedAt === 0) set(first);
    });
    if (source !== mine) return;
    set({ ...next, error: null });
    await save(mine);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (source !== mine) return;
    // They do not work there any more, and its prices do not belong on this phone.
    if (error.status === 403) await forgetCopy(undefined);
    set({ error });
  } finally {
    if (source === mine) set({ isLoading: false });
  }
}

async function ask(
  { call, sellerId }: NonNullable<typeof source>,
  onPage: (first: Pick<State, 'items' | 'holds' | 'tables'>) => void,
): Promise<Omit<State, 'isLoading' | 'error'>> {
  // They are few, and come first: a card can only be sold to the right person when it is known who holds it.
  const pending = { tab: 'pending', as: 'seller', sellerId, limit: PAGE } as const;
  const [{ booths: tables }, { deals }] = await Promise.all([
    repeat(() => call('GET /v1/seller/booths', { query: { sellerId } })),
    repeat(() => call('GET /v1/deals', { query: pending })),
  ]);
  const holds = holdsOf(deals);
  const items = new Map<string, Item>();
  let after: string | undefined;
  for (let page = 0; page < MOST_PAGES; page += 1) {
    const query = { sellerId, isSold: 'false', limit: PAGE, after } as const;
    const found = await repeat(() => call('GET /v1/items', { query }));
    for (const item of found.items) items.set(item.id, short(item));
    onPage({ items: [...items.values()], holds, tables });
    after = found.next ?? undefined;
    if (after === undefined) break;
  }
  for (const [id, item] of meanwhile) {
    if (item === undefined) items.delete(id);
    else items.set(id, item);
  }
  const isWhole = after === undefined;
  return { items: newestFirst(items.values()), holds, tables, isWhole, loadedAt: Date.now() };
}

/** The offers that hold a card now. */
export const holdsOf = (deals: Answer<'GET /v1/deals'>['deals']): Hold[] =>
  deals.flatMap(({ id, itemId, other, amountCents, channel: way, hold, status }) =>
    status === 'accepted' && hold?.isActive
      ? [{ id, itemId, other, amountCents, channel: way, hold }]
      : [],
  );

/** What the page knows by now, with every own change until this moment. */
async function save(mine: NonNullable<typeof source>): Promise<void> {
  // Somebody can sign out while it is loaded, and then it must not stay for the next person.
  const isTheirs = () => source === mine && signedInId() === mine.userId;
  if (!isTheirs()) return;
  writeCopied(undefined); // when this breaks in the middle, there is none
  await withDatabase((database) =>
    write(database, 'items', (transaction) => {
      if (!isTheirs()) return;
      const store = transaction.objectStore('items');
      store.clear();
      for (const item of state.items) store.put(item);
    }),
  );
  if (!isTheirs()) return;
  const { holds, tables, isWhole, loadedAt } = state;
  const { sellerId } = mine;
  writeCopied({ shape: SHAPE, sellerId, holds, tables, isWhole, loadedAt } satisfies About);
  channel?.postMessage('changed');
}

/** As the page knows it. */
export const presentCopy = (): Omit<Copy, 'reload'> => state;

/** The own inventory on this phone, which can be looked through without a connection. */
export function useCopy(): Copy {
  const { call } = useServices();
  const sellerId = useShop()?.sellerId;
  const present = useSyncExternalStore(subscribe, presentCopy, () => NOTHING);
  useEffect(() => {
    if (sellerId === undefined) return;
    const look = () => {
      if (document.visibilityState === 'visible') run(() => openCopy(call, sellerId));
    };
    look();
    document.addEventListener('visibilitychange', look);
    addEventListener('online', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      removeEventListener('online', look);
    };
  }, [call, sellerId]);
  // For a moment after another shop was chosen, or somebody else has signed in, it is still the old one.
  const isMine = source?.sellerId === sellerId && source?.userId === signedInId();
  const copy = isMine ? present : NOTHING;
  return useMemo(() => ({ ...copy, reload: () => run(load) }), [copy]);
}

async function change(changes: ReadonlyMap<string, Item | undefined>): Promise<void> {
  for (const [id, item] of changes) meanwhile.set(id, item);
  const others = state.items.filter(({ id }) => !changes.has(id));
  set({
    items: newestFirst([...others, ...[...changes.values()].filter((item) => item !== undefined)]),
  });
  await withDatabase((database) =>
    write(database, 'items', (transaction) => {
      const store = transaction.objectStore('items');
      for (const [id, item] of changes) {
        if (item === undefined) store.delete(id);
        else store.put(item);
      }
    }),
  ).catch(() => {}); // it is loaded again when it is old
  channel?.postMessage('changed');
}

/** Puts the answer to an own change into the copy, so that nobody sees the old price. */
export async function putItem(item: FullItem): Promise<void> {
  if (source?.sellerId !== item.sellerId || source.userId !== signedInId()) return;
  const isUnsold = item.saleState === 'available' || item.saleState === 'reserved';
  await change(new Map([[item.id, isUnsold ? short(item) : undefined]]));
}

/** The same after many were shown or taken down at once. */
export async function putVisibility(
  itemIds: readonly string[],
  visibility: Item['visibility'],
): Promise<void> {
  const ids = new Set(itemIds);
  const items = state.items.filter(({ id }) => ids.has(id));
  await change(new Map(items.map((item) => [item.id, { ...item, visibility }])));
}

/** It is sold or deleted. */
export const dropItem = (itemId: string): Promise<void> => change(new Map([[itemId, undefined]]));

/** The API has said that something in it is wrong. */
export const mustReload = (): void => run(load);

/** For a sign-out: empties the copy, unless it belongs to this person. */
export async function forgetCopy(exceptFor: string | undefined): Promise<void> {
  // forgetOthers() in kept.ts has taken away what others knew about theirs.
  if (exceptFor !== undefined && exceptFor === signedInId() && readCopied() !== undefined) return;
  writeCopied(undefined);
  source = undefined;
  state = NOTHING;
  await withDatabase((database) =>
    write(database, 'items', (transaction) => {
      transaction.objectStore('items').clear();
    }),
  );
}
