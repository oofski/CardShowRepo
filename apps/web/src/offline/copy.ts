import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { type Answer, ApiError, type Call } from '../api/call.ts';
import { now } from '../api/clock.ts';
import { repeat } from '../api/repeat.ts';
import { signedInId } from '../auth/session.ts';
import { readCopied, writeCopied } from '../kept.ts';
import { useMe, useShop } from '../person.tsx';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import { formOf, writeUnsaved } from '../unsaved.ts';
import { inRoom } from '../world.ts';
import { keepOpen, readAll, write } from './database.ts';
import { noticing } from './noticing.ts';

type FullItem = Answer<'GET /v1/items/{itemId}'>;
type FullPhoto = FullItem['photos'][number];

/** An own card without the links of its photos, which are good for an hour. Only the small one of the front stays. */
export type Item = Omit<FullItem, 'photos'> & {
  photos: (Pick<FullPhoto, 'id' | 'kind' | 'status' | 'problem' | 'certCheck'> & {
    thumbnail: string | null;
    /** Of a photo that this phone has from before D82 it says nothing. */
    cut?: FullPhoto['cut'];
  })[];
};
type Deal = Answer<'GET /v1/deals'>['deals'][number];
/** Of an offer that the seller has accepted. */
export type Hold = Pick<Deal, 'id' | 'itemId' | 'other' | 'amountCents' | 'channel' | 'hold'>;
export type Table = Answer<'GET /v1/seller/booths'>['booths'][number];

/** What an owner paid is on their phone too, because they need it at the table. false leaves it out. */
const KEEPS_COST = true;
/**
 * Raise it only when the app cannot live with a copy of before. Every phone then loads its cards again, and one that has no
 * reception has none.
 */
const SHAPE = 1;
const PAGE = 100;
const MOST_PAGES = 50;
const OLD_MS = 10 * 60_000;
/** A week: whoever has written their sales on paper at a show on the weekend types them in on one of the days after it. */
const SHOWS_OVER_MS = 7 * 86_400_000;

/** All about the copy but its items, which are too many for localStorage. */
interface About {
  shape: number;
  sellerId: string;
  loadedAt: number;
  isWhole: boolean;
  holds: Hold[];
  tables: Table[];
  /** It broke off in the middle, or something in it is known to be wrong. So it is loaded again whatever its age is. */
  isOutdated?: boolean;
}

export interface Copy extends Pick<About, 'holds' | 'tables' | 'isWhole'> {
  /** Unsold items of the chosen shop, the newest first. What waits on this phone is not laid over them. */
  items: readonly Item[];
  /** So many of the newest are on the disk, for a start without a connection. The page can know more. */
  kept: number;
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
  kept: 0,
  loadedAt: 0,
  isLoading: false,
  error: null,
};

const withDatabase = keepOpen('copy', 1, ['items']);
const listeners = new Set<() => void>();
/** Tells the other tabs. Not made before somebody needs it: the web server reads this file too. */
let channel: BroadcastChannel | undefined;
/** There is a new copy, or something in it has changed. */
type Message = 'all' | { sellerId: string; changes: Changes };

/** Whose copy the page knows, and how it gets a new one. */
let source: { userId: string; sellerId: string; call: Call } | undefined;
let state = NOTHING;
/** Whether the page has what is on the disk, or something newer. */
let isRead = false;
/** As in About. */
let isOutdated = false;
/** How often in a row nobody gave us a new one, and when that was for the last time. */
let failures = 0;
let failedAt = 0;
/** undefined: the card is sold or deleted. */
type Changes = Map<string, Item | undefined>;
/** Since a copy was last asked for, in any tab. What is read or loaded meanwhile can be from before them. */
let meanwhile: Changes = new Map();

function set(next: Partial<State>): void {
  const { items: before } = state;
  state = { ...state, ...next };
  // What somebody has typed about a card and not saved goes with it. Otherwise it would hold up a new version of the app.
  if (state.items !== before && state.isWhole) {
    const present = new Set(state.items.map(({ id }) => id));
    for (const { id } of before) if (!present.has(id)) writeUnsaved(formOf(id), undefined);
  }
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  if (channel === undefined) {
    channel = new BroadcastChannel(inRoom('copy'));
    channel.addEventListener('message', ({ data }: MessageEvent<Message>) => {
      if (data !== 'all') {
        if (source?.sellerId === data.sellerId) apply(data.changes);
        return;
      }
      if (!state.isLoading) meanwhile = new Map(); // the new copy knows them, and more
      run(readKeptCopy);
    });
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function short({ photos, costCents, ...item }: FullItem): Item {
  return {
    ...item,
    ...(KEEPS_COST && costCents !== undefined && { costCents }),
    photos: photos.map(({ id, kind, status, problem, certCheck, links, cut }) => {
      const thumbnail = kind === 'front' ? (links?.thumbnail ?? null) : null;
      return { id, kind, status, problem, certCheck, thumbnail, cut };
    }),
  };
}

/** As the API sends them. */
const newestFirst = (items: readonly Item[]): Item[] =>
  items.toSorted((a, b) => {
    const isOlder = a.createdAt === b.createdAt ? a.id < b.id : a.createdAt < b.createdAt;
    return isOlder ? 1 : -1;
  });

/** With what has changed since they were asked for. */
function withChanges(found: Iterable<Item>): Item[] {
  const items: Changes = new Map([...found].map((item) => [item.id, item]));
  for (const [id, item] of meanwhile) items.set(id, item);
  return newestFirst([...items.values()].filter((item) => item !== undefined));
}
function apply(changes: Changes): void {
  for (const [id, item] of changes) meanwhile.set(id, item);
  set({ items: withChanges(state.items) });
}

/** What is on the phone, unless it is of another shop or of another version of the app. */
async function readKeptCopy(): Promise<void> {
  const mine = source;
  const about = readCopied<About>();
  if (about?.shape !== SHAPE || about.sellerId !== mine?.sellerId) return;
  const items = await withDatabase((database) => readAll<Item>(database, 'items'));
  const { holds, tables, isWhole, loadedAt } = about;
  if (source !== mine) return;
  isOutdated = about.isOutdated ?? false;
  set({ items: withChanges(items), holds, tables, isWhole, kept: items.length, loadedAt });
}

/** Shows what is on the phone, and loads a new copy when that is old. */
export async function openCopy(call: Call, sellerId: string): Promise<void> {
  const userId = signedInId();
  if (userId === undefined) return;
  if (source?.userId !== userId || source.sellerId !== sellerId) {
    source = { userId, sellerId, call };
    state = NOTHING;
    meanwhile = new Map();
    isRead = false;
    isOutdated = false;
  }
  if (!isRead && !state.isLoading) {
    const mine = source;
    set({ isLoading: true });
    try {
      await readKeptCopy();
      if (source === mine) isRead = true;
    } catch {
      // Some phones need a moment. Without a connection there is nothing else.
      setTimeout(() => {
        if (source === mine) run(() => openCopy(call, sellerId));
      }, 5_000);
    }
    if (source !== mine) return;
    set({ isLoading: false });
  }
  // Also when somebody has set the clock of the phone back.
  if (isOutdated || Math.abs(Date.now() - state.loadedAt) > OLD_MS) await load();
}

/** Later each time while the API is away, and as late as it wants. By then a copy is old anyway. */
export const isTooEarly = (): boolean => {
  const waitMs = Math.max(Math.min(60_000 * 2 ** failures, OLD_MS), state.error?.waitMs ?? 0);
  return failures > 0 && Math.abs(Date.now() - failedAt) < waitMs;
};

async function load(): Promise<void> {
  const mine = source;
  if (mine === undefined || state.isLoading) return;
  set({ isLoading: true });
  meanwhile = new Map();
  isOutdated = false; // whatever is said from now on is about the new one, too
  /** Each page of the first copy goes to the disk at once: the next one can hang, and then somebody closes the app. */
  let writing: Promise<void> | undefined;
  const written = new Set<string>();
  try {
    const next = await ask(mine, (first, page) => {
      // Somebody with a new phone and thousands of cards sees the first ones at once. One that is whole stays until then.
      if (source !== mine || (state.loadedAt > 0 && state.isWhole)) return;
      const items = withChanges(first.items);
      if (items.length < state.items.length) return;
      set({ ...first, items, isWhole: false });
      const only = writing && page;
      // A slow phone can still write the first pages when the last one is there. Then all of it is written at once.
      writing = (writing ?? Promise.resolve()).then(() =>
        state.isWhole ? undefined : save(mine, { only, written }),
      );
      writing.catch(() => {}); // the phone is full, and nothing that comes after this page is written either
    });
    if (source !== mine) return;
    isRead = true;
    failures = 0;
    set({ ...next, error: null });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (source !== mine) return;
    isOutdated = true;
    failures += 1;
    failedAt = Date.now();
    // They do not work there any more, and its prices do not belong on this phone. 404: they work for another shop.
    if (error.status === 403 || error.status === 404) await forgetCopy(undefined);
    set({ error });
    // With a part of it, which is on the disk by now, they can look up and sell most of their cards all the same.
    if (!state.isWhole) set({ loadedAt: state.loadedAt || Date.now() });
    return;
  } finally {
    if (source === mine) set({ isLoading: false });
  }
  // Something has changed while this copy was on its way, so it can be from before that.
  if (isOutdated && state.error === null) run(load);
  // Not a part of the loading: whoever wants a newer one gets it, also while the disk is slow.
  await writing?.catch(() => {});
  await save(mine);
}

async function ask(
  { call, sellerId }: NonNullable<typeof source>,
  onPage: (first: Pick<State, 'items' | 'holds' | 'tables'>, page: Set<string>) => void,
): Promise<Omit<State, 'isLoading' | 'error' | 'kept'>> {
  // They are few, and come first: a card can only be sold to the right person when it is known who holds it.
  const [next, past, deals] = await Promise.all([
    repeat(() => call('GET /v1/seller/booths', { query: { sellerId } })),
    repeat(() => call('GET /v1/seller/booths', { query: { sellerId, isOver: 'true' } })),
    askPending(call, sellerId),
  ]);
  const isLately = ({ show }: Table) => now() - Date.parse(show.endsAt) < SHOWS_OVER_MS;
  const tables = [...next.booths, ...past.booths.filter(isLately)];
  const holds = holdsOf(deals);
  const items = new Map<string, Item>();
  let after: string | undefined;
  for (let page = 0; page < MOST_PAGES; page += 1) {
    const query = { sellerId, isSold: 'false', limit: PAGE, after } as const;
    const found = await repeat(() => call('GET /v1/items', { query }));
    for (const item of found.items) items.set(item.id, short(item));
    after = found.next ?? undefined;
    if (after === undefined) break;
    onPage({ items: [...items.values()], holds, tables }, new Set(found.items.map(({ id }) => id)));
  }
  const isWhole = after === undefined;
  return { items: withChanges(items.values()), holds, tables, isWhole, loadedAt: Date.now() };
}

/** Every offer to a shop that is not over. A hold can stand behind more open ones than a page has. */
export async function askPending(call: Call, sellerId: string): Promise<Deal[]> {
  const deals: Deal[] = [];
  let after: string | undefined;
  do {
    const query = { tab: 'pending', as: 'seller', sellerId, limit: PAGE, after } as const;
    const found = await repeat(() => call('GET /v1/deals', { query }));
    deals.push(...found.deals);
    after = found.next ?? undefined;
  } while (after !== undefined);
  return deals;
}

/** The offers that hold a card now. */
export const holdsOf = (deals: readonly Deal[]): Hold[] =>
  deals.flatMap(({ id, itemId, other, amountCents, channel: way, hold, status }) =>
    status === 'accepted' && hold?.isActive
      ? [{ id, itemId, other, amountCents, channel: way, hold }]
      : [],
  );

/**
 * What the page knows by now, with every own change until this moment. `part`: the rest of the first copy is still on its
 * way. `only`: these cards, because those before them are on the disk already. `written`: the ids of all that are.
 */
async function save(
  mine: NonNullable<typeof source>,
  part?: { only: ReadonlySet<string> | undefined; written: Set<string> },
): Promise<void> {
  // Somebody can sign out while it is loaded, and then it must not stay for the next person.
  const isTheirs = () => source === mine && signedInId() === mine.userId;
  if (!isTheirs()) return;
  const { sellerId } = mine;
  // Those of another shop go first. Of the same shop the old ones stay when the phone has no room for the new ones.
  if (readCopied<About>()?.sellerId !== sellerId) writeCopied(undefined);
  const only = part?.only;
  let items: readonly Item[] = [];
  await withDatabase((database) =>
    write(database, 'items', (transaction) => {
      if (!isTheirs()) return;
      const store = transaction.objectStore('items');
      if (only === undefined) store.clear();
      items = state.items.filter(({ id }) => only?.has(id) ?? true);
      for (const item of items) store.put(item);
    }),
  );
  if (!isTheirs()) return;
  for (const { id } of items) part?.written.add(id);
  set({ kept: part?.written.size ?? items.length });
  const { holds, tables, isWhole, loadedAt } = state;
  const about: About = {
    shape: SHAPE,
    sellerId,
    holds,
    tables,
    isWhole: isWhole && part === undefined, // the last page can have arrived while this was written
    loadedAt: loadedAt || Date.now(),
  };
  writeCopied(isOutdated || part ? { ...about, isOutdated: true } : about);
  // The other tabs read all of it each time, so they hear of it once.
  if (part === undefined) channel?.postMessage('all' satisfies Message);
}

/** As the page knows it. */
export const presentCopy = (): Omit<Copy, 'reload'> => state;

/** The own inventory on this phone, which can be looked through without a connection. */
export function useCopy(): Copy {
  const { call } = useServices();
  const queries = useQueryClient();
  const isKnown = useMe() !== undefined;
  const sellerId = useShop()?.sellerId;
  const present = useSyncExternalStore(subscribe, presentCopy, () => NOTHING);
  useEffect(() => {
    if (sellerId === undefined) {
      // They have no shop any more.
      if (isKnown && readCopied() !== undefined) run(() => forgetCopy(undefined));
      return;
    }
    const ask = noticing(call, queries);
    const look = () => {
      if (document.visibilityState === 'visible') run(() => openCopy(ask, sellerId));
    };
    look();
    // The page can lie open on the table for the whole day.
    const timer = setInterval(() => {
      if (!isTooEarly()) look();
    }, 60_000);
    document.addEventListener('visibilitychange', look);
    addEventListener('online', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
      removeEventListener('online', look);
    };
  }, [call, queries, sellerId, isKnown]);
  // For a moment after another shop was chosen, or somebody else has signed in, it is still the old one.
  const isMine = source?.sellerId === sellerId && source?.userId === signedInId();
  const copy = isMine ? present : NOTHING;
  return useMemo(() => ({ ...copy, reload: () => run(load) }), [copy]);
}

async function change(changes: Changes): Promise<void> {
  if (source === undefined) return;
  const { sellerId } = source;
  apply(changes);
  // The list on the disk can be that of another shop. Nothing new belongs there, but what is gone is gone there too.
  const isTheirs = (readCopied<About>() ?? source).sellerId === sellerId;
  await withDatabase((database) =>
    write(database, 'items', (transaction) => {
      const store = transaction.objectStore('items');
      for (const [id, item] of changes) {
        if (item === undefined) store.delete(id);
        else if (isTheirs) store.put(item);
      }
    }),
  ).catch(noteWrong); // the phone is full, for example
  channel?.postMessage({ sellerId, changes } satisfies Message);
}

/** Also for the next start, when the phone is switched off before a new one is here. */
function noteWrong(): void {
  isOutdated = true;
  const about = readCopied<About>();
  if (about !== undefined) writeCopied({ ...about, isOutdated } satisfies About);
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

/** The API has said that something in it is wrong, or this person has just done something that changes it. */
export function mustReload(): void {
  noteWrong();
  run(load);
}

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
