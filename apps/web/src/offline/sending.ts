import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { type Answer, ApiError, type Call, createCall, type ReadRoute } from '../api/call.ts';
import { report } from '../report.ts';
import { run } from '../run.ts';
import { type Services, useServices } from '../services.tsx';
import { dropItem, mustReload, putItem } from './copy.ts';
import {
  type Entry,
  finished,
  itemIdOf,
  type Lane,
  nextEntry,
  outdated,
  type PhotoEntry,
  type Problem,
  problemOf,
  type Verdict,
  verdictOf,
  without,
} from './entries.ts';
import { noticing } from './noticing.ts';
import { change, presentEntries, readEntries, readFile, subscribe } from './store.ts';

const AGAIN_MS = 5_000;
const STOPPED_MS = 60_000;
/** Shorter than the two hours for which the link of an upload is good. */
const LINK_MS = 110 * 60_000;
/** The storage of photos can be broken while the API is there. */
const TIMES_NOT_UPLOADED = 10;
/** Small things go on when the page is closed. Browsers allow that for little data only, so never for a photo. */
const SMALL = { timeoutMs: 10_000, keepalive: true };

const UPLOADED = 'POST /v1/items/{itemId}/photos/{photoId}/uploaded';

/** patienceMs: longer than one step can take. Whoever has the lock for that long is asleep. */
const LANES = {
  small: { lock: 'waiting', atOnce: 1, patienceMs: 30_000 },
  photos: { lock: 'waiting-photos', atOnce: 2, patienceMs: 180_000 },
} satisfies Record<Lane, { lock: string; atOnce: number; patienceMs: number }>;

/** Nothing goes out in this lane before `until`. A connection that is only missing has no problem. */
export interface Pause {
  until: number;
  problem?: Problem;
}
let pauses: Partial<Record<Lane, Pause>> = {};
const listeners = new Set<() => void>();
function pause(lane: Lane, next: Pause | undefined): void {
  if (pauses[lane] === next) return;
  pauses = { ...pauses, [lane]: next };
  for (const listener of listeners) listener();
}

/** Why the small things or the photos of this person do not go out now, when there is more to say than "no connection". */
export function usePauses(): Partial<Record<Lane, Pause>> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pauses,
    () => pauses,
  );
}

/**
 * One tab at a time. The browser gives the lock back when a tab is closed or breaks, and not when a phone has put it to
 * sleep: then it is taken from there. Two tabs at once are no harm, because the API knows the same thing again.
 */
async function withLock(lane: Lane, work: () => Promise<void>): Promise<void> {
  const { lock, patienceMs } = LANES[lane];
  let working: Promise<void> | undefined;
  const begin = () => (working = work());
  const end = new AbortController();
  const timer = setTimeout(() => end.abort(), patienceMs);
  // Rejects when nobody gave it back in time, and when another tab has taken it from us. Then our work still goes on.
  await navigator.locks.request(lock, { signal: end.signal }, begin).catch(() => {});
  clearTimeout(timer);
  if (working === undefined) {
    await navigator.locks.request(lock, { steal: true }, begin).catch(() => {});
  }
  await working;
}

/** Sends what waits, as long as this person is signed in. Gives the function that stops it. */
export function startSending(
  { app, auth }: Pick<Services, 'app' | 'auth'>,
  queries: QueryClient,
): () => void {
  const userId = auth.read()?.userId;
  if (userId === undefined) return () => {};
  const token = async (refused?: string) => {
    const found = await auth.token(refused);
    // Somebody else can have signed in meanwhile, in another tab too. Nothing of this person goes out in their name.
    return auth.read()?.userId === userId ? found : undefined;
  };
  const sender = createSender(userId, createCall({ apiUrl: app.apiUrl, token }), queries);
  current = sender;
  pauses = {};

  const wake = () => {
    if (document.visibilityState === 'visible') run(sender.send);
  };
  const connected = () => {
    sender.forgetConnection();
    wake();
  };
  const timer = setInterval(wake, AGAIN_MS);
  const unsubscribe = subscribe(wake);
  addEventListener('online', connected);
  document.addEventListener('visibilitychange', connected);
  run(() => change((all) => outdated(all, Date.now())));
  connected();
  return () => {
    sender.stop();
    clearInterval(timer);
    unsubscribe();
    removeEventListener('online', connected);
    document.removeEventListener('visibilitychange', connected);
    if (current === sender) current = undefined;
  };
}

type Sender = ReturnType<typeof createSender>;
let current: Sender | undefined;

/** For the whole time that the app is open. */
export function useSending(): void {
  const services = useServices();
  const queries = useQueryClient();
  useEffect(() => startSending(services, queries), [services, queries]);
}

/** Tries now. Resolves when nothing more can go out, and after a few seconds at the latest: photos take their time. */
export async function sendNow(): Promise<void> {
  if (current === undefined) return;
  current.forgetConnection();
  await Promise.race([current.send(), new Promise((resolve) => setTimeout(resolve, AGAIN_MS))]);
}

/** What somebody is changing or deleting at the moment. Otherwise it could go out as it was, and that is final. */
const held = new Set<string>();

/** Keeps something from going out. Call what it gives when the person has decided. */
export function holdBack(id: string): () => void {
  held.add(id);
  return () => {
    held.delete(id);
    run(sendNow);
  };
}

/** The file of a photo did not get to the storage. */
class NotUploaded extends Error {
  /** The next try needs a new link. */
  readonly isOldLink: boolean;

  constructor(isOldLink: boolean) {
    super('The photo did not arrive');
    this.isOldLink = isOldLink;
  }
}

async function upload(url: string, body: ArrayBuffer, contentType: string): Promise<void> {
  const end = new AbortController();
  const timer = setTimeout(() => end.abort(), 120_000);
  const headers = { 'content-type': contentType };
  let text = '';
  try {
    const answer = await fetch(url, { method: 'PUT', headers, body, signal: end.signal });
    if (answer.ok) return;
    text = await answer.text();
  } catch {
    throw new NotUploaded(false);
  } finally {
    clearTimeout(timer);
  }
  // An earlier one has arrived, and only its answer got lost.
  if (text.includes('KeyAlreadyExists')) return;
  throw new NotUploaded(text.includes('InvalidJWT'));
}

/** What is different on the pages after a sale. */
const ABOUT_SALES: ReadRoute[] = [
  'GET /v1/deals',
  'GET /v1/items/{itemId}',
  'GET /v1/sales',
  'GET /v1/subscriptions',
];

export function createSender(userId: string, plainCall: Call, queries: QueryClient) {
  const call = noticing(plainCall, queries);
  let isOver = false;
  let hasSold = false;
  /** When the API was heard for the last time. */
  let heardAt = 0;
  /** What broke by itself lets the others go first. */
  const resting = new Map<string, number>();
  const running: Partial<Record<Lane, Promise<void> | undefined>> = {};
  /** Since the last look at them began. */
  const asked = new Set<Lane>();

  /** Without this question, each try in a hall without Wi-Fi would make something unclear that nobody can correct then. */
  async function isThere(): Promise<boolean> {
    if (navigator.onLine === false) return false;
    if (Date.now() - heardAt < 3_000) return true;
    const settings = await call('GET /v1/settings', {}, { timeoutMs: 4_000 }).catch(
      () => undefined,
    );
    // A page of the hall can answer instead.
    if (typeof settings?.onlinePayments !== 'boolean') return false;
    heardAt = Date.now();
    return true;
  }

  const nextOf = (all: readonly Entry[], lane: Lane, sending: readonly string[] = []) => {
    for (const [id, until] of resting) if (until <= Date.now()) resting.delete(id);
    const notNow = new Set([...sending, ...resting.keys(), ...held]);
    return nextEntry(all, { userId, lane, sending: notNow });
  };

  /** One after the other, until nothing is left or something has to wait. Each time another tab can come in between. */
  async function empty(lane: Lane): Promise<void> {
    const mayGo = () => !isOver && Date.now() >= (pauses[lane]?.until ?? 0);
    while (mayGo() && nextOf(presentEntries(), lane) !== undefined) {
      if (!(await isThere())) {
        pause(lane, { until: Date.now() + AGAIN_MS });
        return;
      }
      let count = 0;
      await withLock(lane, async () => {
        const all = await readEntries();
        const batch: Entry[] = [];
        while (!isOver && batch.length < LANES[lane].atOnce) {
          const chosen = batch.map(({ id }) => id);
          const next = nextOf(all, lane, chosen);
          if (next === undefined) break;
          batch.push(next);
        }
        count = batch.length;
        await Promise.all(batch.map((entry) => sendOne(entry, itemIdOf(entry, all) ?? '')));
      });
      if (count === 0) return; // another tab was first, and this one hears of it in a moment
    }
  }

  /** Changes it, unless another tab or the person has done something about it meanwhile. */
  const save = (id: string, how: (entry: Entry) => Entry) =>
    change((all) => {
      const entry = all.find((one) => one.id === id && one.state === 'waiting');
      return entry && { put: [how(entry)], before: entry };
    });

  async function sendOne({ id }: Entry, itemId: string): Promise<void> {
    const marked = await save(id, (entry) => ({ ...entry, isUnclear: true }));
    if (marked === undefined) return;
    // As it is on the disk now, and not as it was when it was chosen.
    const entry = marked.before;
    let result: unknown;
    try {
      result = await request(entry, itemId);
    } catch (error) {
      if (error instanceof NotUploaded) {
        await notUploaded(entry);
        return;
      }
      if (!(error instanceof ApiError)) report(error); // a mistake of ours
      result = error instanceof ApiError ? error : new ApiError('POST /v1/items', 0);
    }
    const verdict = verdictOf(entry, result);
    // Every no of the API is a sign of life too.
    if (!(result instanceof ApiError) || result.status < 500) heardAt = Date.now();
    await settle(entry, itemId, verdict, result);
  }

  function request(entry: Entry, itemId: string): Promise<unknown> {
    const { id: clientId, sellerId } = entry;
    if (entry.kind === 'photo') return sendPhoto(entry, itemId);
    if (entry.kind === 'add') {
      return call('POST /v1/items', { body: { ...entry.body, sellerId, clientId } }, SMALL);
    }
    const body = { ...entry.body, clientId };
    return call('POST /v1/items/{itemId}/mark-sold', { path: { itemId }, body }, SMALL);
  }

  /** Three steps. Each of them is saved, so nothing begins anew when the connection is lost. */
  async function sendPhoto(entry: PhotoEntry, itemId: string): Promise<unknown> {
    const { id, side, contentType, bytes, corners, urlUntil = 0 } = entry;
    let { photoId, url } = entry;
    const note = (step: Partial<PhotoEntry>) =>
      save(id, (one) => (one.kind === 'photo' ? { ...one, ...step } : one));
    const path = { itemId };
    if (!entry.isUploaded) {
      if (photoId === undefined || url === undefined || urlUntil < Date.now()) {
        const body = { kind: side, contentType, bytes };
        const made = await call('POST /v1/items/{itemId}/photos', { path, body }, SMALL);
        photoId = made.photo.id;
        url = made.upload.url;
        await note({ photoId, url, urlUntil: Date.now() + LINK_MS });
      }
      const file = await readFile(id);
      // The phone has lost it, so somebody has to take it again.
      if (file === undefined) throw new ApiError(UPLOADED, 410, { code: 'photo_missing' });
      await upload(url, file, contentType).catch(async (error: unknown) => {
        if (error instanceof NotUploaded && error.isOldLink) await note({ urlUntil: 0 });
        throw error;
      });
      await note({ isUploaded: true });
    }
    const body = corners === undefined ? {} : { corners };
    try {
      return await call(UPLOADED, { path: { ...path, photoId: photoId ?? '' }, body }, SMALL);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      // It waited for too long, and its place is gone.
      await note({ isUploaded: false, urlUntil: 0 });
      throw new NotUploaded(true);
    }
  }

  /** Whether that is the storage or the connection decides how often it is worth a try. */
  async function notUploaded({ id, tries: before }: Entry): Promise<void> {
    const tries = (await isThere()) ? before + 1 : before;
    const isStuck = tries >= TIMES_NOT_UPLOADED;
    const problem = { status: 0, code: 'not_uploaded', message: 'The photo did not arrive' };
    await save(id, (entry) => ({
      ...entry,
      isUnclear: false,
      tries,
      ...(isStuck && { state: 'stuck', problem }),
    }));
    if (tries > before) resting.set(id, Date.now() + AGAIN_MS);
    else pause('photos', { until: Date.now() + AGAIN_MS });
  }

  async function settle(
    entry: Entry,
    itemId: string,
    verdict: Verdict,
    result: unknown,
  ): Promise<void> {
    const { id, isUnclear } = entry;
    const lane = entry.kind === 'photo' ? 'photos' : 'small';
    const until = (waitMs: number) => Date.now() + waitMs;
    const now = new Date().toISOString();
    switch (verdict.what) {
      case 'done':
        pause(lane, undefined);
        await change((all) => {
          const waiting = all.find((one) => one.id === id && one.state === 'waiting');
          return waiting && finished(all, waiting, result, now);
        });
        if (entry.kind === 'add') await putItem(result as Answer<'POST /v1/items'>);
        if (entry.kind === 'sale') {
          hasSold = true;
          await dropItem(itemId);
        }
        return;
      case 'later': {
        const { waitMs, tries } = verdict;
        await save(id, (one) => ({ ...one, isUnclear: verdict.isUnclear, tries }));
        if (tries > entry.tries) {
          resting.set(id, until(waitMs));
          return;
        }
        // The API itself has said how long. Nothing but the time ends that.
        const isAsked = result instanceof ApiError && result.waitMs !== undefined;
        pause(lane, { until: until(waitMs), ...(isAsked && { problem: problemOf(result) }) });
        return;
      }
      case 'without':
        await save(id, (one) => without(one, verdict.field));
        return;
      case 'drop': {
        // The API says the same about a card on hold. That ends, and then the card needs its photo.
        const isSold = await call('GET /v1/items/{itemId}', { path: { itemId } }).then(
          ({ saleState }) => saleState !== 'reserved' && saleState !== 'available',
          () => false,
        );
        const done = { state: 'done', doneAt: now, notes: ['not_available'] } as const;
        await save(id, (one) => ({ ...one, isUnclear, ...(isSold && done) }));
        if (!isSold) resting.set(id, until(STOPPED_MS));
        return;
      }
      case 'stuck': {
        const { problem } = verdict;
        // After an error of ours it may be saved all the same. Whoever may not do it hears nothing about an earlier try.
        const mayBeSaved = problem.status >= 500 || (isUnclear && problem.status === 403);
        await save(id, (one) => ({ ...one, state: 'stuck', problem, isUnclear: mayBeSaved }));
        // What this phone knows about its cards is wrong.
        if (problem.code === 'already_sold' || problem.code === 'not_found') mustReload();
        return;
      }
      case 'stop':
        await save(id, (one) => ({ ...one, isUnclear }));
        pause(lane, { until: until(STOPPED_MS), problem: verdict.problem });
        return;
      case 'sign_in': {
        await save(id, (one) => ({ ...one, isUnclear }));
        const problem = { status: 401, code: 'sign_in_required', message: '' };
        pause(lane, { until: until(STOPPED_MS), problem });
      }
    }
  }

  async function work(lane: Lane): Promise<void> {
    try {
      // Somebody can ask when the last look is over already. Then it looks once more.
      while (asked.delete(lane)) await empty(lane);
    } finally {
      running[lane] = undefined;
    }
    if (!hasSold) return;
    hasSold = false; // once for all that went out together
    for (const route of ABOUT_SALES) run(() => queries.invalidateQueries({ queryKey: [route] }));
  }

  return {
    /** Both lanes, until nothing more can go out. The same promise for everybody who asks meanwhile. */
    send: async (): Promise<void> => {
      await Promise.all(
        (['small', 'photos'] as const).map((lane) => {
          asked.add(lane);
          return (running[lane] ??= work(lane));
        }),
      );
    },
    /** Something tells us that it is worth a try. What the API has asked us to wait stays. */
    forgetConnection: () => {
      for (const lane of ['small', 'photos'] as const) {
        if (pauses[lane]?.problem === undefined) pause(lane, undefined);
      }
    },
    stop: () => {
      isOver = true;
    },
  };
}
