import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { ABOUT_SALES } from '../api/about-items.ts';
import { type Answer, ApiError, type Call, createCall, type ReadRoute } from '../api/call.ts';
import { presentClock } from '../api/clock.ts';
import { loadChanged } from '../api/queries.ts';
import { report } from '../report.ts';
import { run } from '../run.ts';
import type { Services } from '../services.tsx';
import { inRoom } from '../world.ts';
import { dropItem, mustReload, putItem } from './copy.ts';
import { type Entry, itemIdOf, type PhotoEntry, type Problem } from './entries.ts';
import { noticing } from './noticing.ts';
import { presentHeld, setSender } from './sender.ts';
import {
  change,
  changeAnyway,
  isFull,
  presentEntries,
  readEntries,
  readFile,
  saveRemembered,
  subscribe,
} from './store.ts';
import { NotUploaded, upload } from './upload.ts';
import {
  finished,
  type Lane,
  nextEntry,
  outdated,
  problemOf,
  type Verdict,
  verdictOf,
  withRightTime,
  without,
} from './verdicts.ts';

const AGAIN_MS = 5_000;
const STOPPED_MS = 60_000;
/** Reception can be back for a few seconds only, and a question that reaches nobody disturbs nobody. */
const NO_ANSWER_MS = 10_000;
/** Each try can take all that a photo has from the data plan of the person. */
const CUT_OFF_MS = 5 * 60_000;
/** Shorter than the two hours for which the link of an upload is good. */
const LINK_MS = 110 * 60_000;
/** The storage of photos can be broken while the API is there. */
const TIMES_NOT_UPLOADED = 10;
/** Small things go on when the page is closed. Browsers allow that for little data only, so never for a photo. */
const SMALL = { timeoutMs: 10_000, keepalive: true };

const UPLOADED = 'POST /v1/items/{itemId}/photos/{photoId}/uploaded';

/** patienceMs: longer than one step can take. Whoever has the lock for that long and does not say a word is asleep. */
const LANES = {
  small: { lock: 'waiting', patienceMs: 30_000 },
  photos: { lock: 'waiting-photos', patienceMs: 180_000 },
} satisfies Record<Lane, { lock: string; patienceMs: number }>;
/** The word of a tab whose photo is on its way, which takes minutes on a weak connection. */
const awake = new BroadcastChannel(inRoom('sending'));

/** It is over as well when somebody has set the clock of the phone back. */
interface Wait {
  since: number;
  until: number;
}
const waitFor = (ms: number): Wait => ({ since: Date.now(), until: Date.now() + ms });
const isOver = (wait: Wait | undefined): boolean =>
  wait === undefined || Date.now() >= wait.until || Date.now() < wait.since;
/** Longer after each failure in a row, and not for all phones of a hall in the same second. */
const longer = (failures: number, most: number): number =>
  Math.min(AGAIN_MS * 2 ** failures, most) * (0.75 + Math.random() / 4);

/** Nothing goes out in this lane before `until`. A connection that is only missing has no problem. */
export interface Pause extends Wait {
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
  const giveUp = () => end.abort();
  let timer = setTimeout(giveUp, patienceMs);
  const hear = ({ data }: MessageEvent<Lane>) => {
    if (data !== lane) return;
    clearTimeout(timer);
    timer = setTimeout(giveUp, patienceMs);
  };
  awake.addEventListener('message', hear);
  // Rejects when nobody gave it back in time, and when another tab has taken it from us. Then our work still goes on.
  await navigator.locks.request(lock, { signal: end.signal }, begin).catch(() => {});
  awake.removeEventListener('message', hear);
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
  // Somebody else can have signed in meanwhile, in another tab too. Nothing of this person goes out in their name.
  const isHere = () => auth.read()?.userId === userId;
  const token: typeof auth.token = async (...refused) => {
    const found = await auth.token(...refused);
    return isHere() ? found : undefined;
  };
  const sender = createSender(userId, createCall({ apiUrl: app.apiUrl, token }), queries);
  const send = async () => {
    if (isHere()) await sender.send();
  };
  const letGo = setSender({ ...sender, send });
  pauses = {};

  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    // Perhaps there is room again, also for what this page only remembers.
    if (isFull()) saveRemembered().catch(() => {});
    run(send);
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
    letGo();
  };
}

/** What is different on the pages after a new card, which only its shop sees. */
const ABOUT_NEW: ReadRoute[] = ['GET /v1/seller/bids', 'GET /v1/seller/pnl'];
/** And after one for the collection, which can be the first: then the person has one from now on. */
const ABOUT_COLLECTED: ReadRoute[] = [
  'GET /v1/me',
  'GET /v1/me/collection',
  'GET /v1/collections/{handle}',
];

export function createSender(userId: string, plainCall: Call, queries: QueryClient) {
  const call = noticing(plainCall, queries);
  let hasEnded = false;
  /** What the pages have to load again. */
  const changed = new Set<ReadRoute>();
  /** When the API was heard for the last time. */
  let heardAt = 0;
  /** Since then nobody has answered so often, and nothing is tried before that. */
  let silences = 0;
  let silence: Wait | undefined;
  /** What failed so often in a row. */
  const failures: Record<Lane, number> = { small: 0, photos: 0 };
  /** What broke by itself lets the others go first. */
  const resting = new Map<string, Wait>();
  /** How often a photo broke off on its way. A smaller one may get through, so the others go first. */
  const cutOffs = new Map<string, number>();
  const running: Partial<Record<Lane, Promise<void> | undefined>> = {};
  /** Since the last look at them began. */
  const asked = new Set<Lane>();
  /** Stops the file that is on its way. */
  let uploading: AbortController | undefined;

  function noteHeard(): void {
    heardAt = Date.now();
    silences = 0;
    silence = undefined;
  }

  /**
   * Without this question, each try in a hall without Wi-Fi would make something unclear that nobody can correct then.
   * `mayStop`: a photo on its way makes room for what is small.
   */
  async function isThere(mayStop = false, timeoutMs = 4_000): Promise<boolean> {
    if (navigator.onLine === false) {
      silence = waitFor(AGAIN_MS); // the phone knows it by itself, so this costs nothing
      return false;
    }
    if (Math.abs(Date.now() - heardAt) < 3_000) return true;
    let error: unknown;
    const settings = await call('GET /v1/settings', {}, { timeoutMs }).catch((reason: unknown) => {
      error = reason;
    });
    // A page of the hall can answer instead.
    if (typeof settings?.onlinePayments === 'boolean') {
      noteHeard();
      return true;
    }
    const isSilent = !(error instanceof ApiError) || error.status === 0;
    if (isSilent && mayStop && uploading !== undefined) {
      // It can fill a weak connection so that nothing else gets through. It begins anew afterwards. What the phone has
      // taken over of it already goes out before the next question.
      uploading.abort();
      uploading = undefined;
      return isThere(false, SMALL.timeoutMs);
    }
    const waitMs = longer(silences, isSilent ? NO_ANSWER_MS : STOPPED_MS);
    silences += 1;
    silence = waitFor(waitMs);
    if (error instanceof ApiError && (error.waitMs ?? 0) >= waitMs) {
      const wait = { ...waitFor(error.waitMs ?? 0), problem: problemOf(error) };
      for (const lane of ['small', 'photos'] as const) if (isOver(pauses[lane])) pause(lane, wait);
    }
    return false;
  }

  const nextOf = (all: readonly Entry[], lane: Lane) => {
    for (const [id, wait] of resting) if (isOver(wait)) resting.delete(id);
    const notNow = new Set([...resting.keys(), ...presentHeld()]);
    return nextEntry(all, { userId, lane, sending: notNow, cutOffs });
  };
  /** Whether something of this lane can go out now. */
  const canGo = (lane: Lane): boolean =>
    !hasEnded &&
    isOver(silence) &&
    isOver(pauses[lane]) &&
    nextOf(presentEntries(), lane) !== undefined;

  /** One after the other, until nothing is left or something has to wait. Each time another tab can come in between. */
  async function empty(lane: Lane): Promise<void> {
    // A sale does not wait for a picture. send() goes on with the photos when nothing small can go out any more.
    while (canGo(lane) && !(lane === 'photos' && canGo('small'))) {
      if (!(await isThere(lane === 'small'))) return;
      let isSent = false;
      await withLock(lane, async () => {
        const all = await readEntries();
        const next = nextOf(all, lane);
        if (hasEnded || next === undefined) return;
        isSent = true;
        await sendOne(next, itemIdOf(next, all) ?? '');
      });
      if (!isSent) return; // another tab was first, and this one hears of it in a moment
    }
  }

  /** Changes it, unless another tab or the person has done something about it meanwhile. */
  const save = (id: string, how: (entry: Entry) => Entry) =>
    changeAnyway((all) => {
      const entry = all.find((one) => one.id === id && one.state === 'waiting');
      return entry && { put: [how(entry)], before: entry };
    });

  async function sendOne({ id }: Entry, itemId: string): Promise<void> {
    const clock = presentClock();
    const timed = (entry: Entry) => (clock.isSure ? withRightTime(entry, clock.ahead) : entry);
    const marked = await save(id, (entry) => ({ ...timed(entry), isUnclear: true }));
    if (marked === undefined) return;
    // As it is on the disk now, and not as it was when it was chosen.
    const entry = timed(marked.before);
    let result: unknown;
    try {
      result = await request(entry, itemId);
    } catch (error) {
      if (error instanceof NotUploaded) {
        await notUploaded(entry, error);
        return;
      }
      if (!(error instanceof ApiError)) report(error); // a mistake of ours
      result = error instanceof ApiError ? error : new ApiError('POST /v1/items', 0);
    }
    const verdict = verdictOf(entry, result);
    // Every no of the API is a sign of life too. Without one the next thing begins with the question.
    if (verdict.what === 'later') heardAt = 0;
    else noteHeard();
    await settle(entry, itemId, verdict, result);
  }

  function request(entry: Entry, itemId: string): Promise<unknown> {
    const { id: clientId, sellerId } = entry;
    if (entry.kind === 'photo') return sendPhoto(entry, itemId);
    if (entry.kind === 'add' && entry.isForCollection) {
      const { priceCents: _price, costCents: _cost, ships: _ships, ...body } = entry.body;
      return call('POST /v1/me/collection', { body: { ...body, clientId } }, SMALL);
    }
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
    const keepStep = (step: Partial<PhotoEntry>) =>
      save(id, (one) => (one.kind === 'photo' ? { ...one, ...step } : one));
    const path = { itemId };
    if (!entry.isUploaded) {
      if (photoId === undefined || url === undefined || urlUntil < Date.now()) {
        const body = { kind: side, contentType, bytes };
        const made = await call('POST /v1/items/{itemId}/photos', { path, body }, SMALL);
        photoId = made.photo.id;
        url = made.upload.url;
        await keepStep({ photoId, url, urlUntil: Date.now() + LINK_MS });
      }
      const file = await readFile(id);
      // The phone has lost it, so somebody has to take it again.
      if (file === undefined) throw new ApiError(UPLOADED, 410, { code: 'photo_missing' });
      uploading = new AbortController();
      const onMove = () => awake.postMessage('photos' satisfies Lane);
      try {
        await upload(url, file, contentType, { signal: uploading.signal, onMove });
      } catch (error) {
        if (error instanceof NotUploaded && error.reason === 'old_link') {
          await keepStep({ urlUntil: 0 });
        }
        throw error;
      } finally {
        uploading = undefined;
      }
      await keepStep({ isUploaded: true });
    }
    const body = corners === undefined ? {} : { corners };
    try {
      return await call(UPLOADED, { path: { ...path, photoId: photoId ?? '' }, body }, SMALL);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      // It waited for too long, and its place is gone.
      await keepStep({ isUploaded: false, urlUntil: 0 });
      throw new NotUploaded('old_link');
    }
  }

  /** Only what the storage does while the API is there decides how often it is worth a try. */
  async function notUploaded({ id, tries: before }: Entry, { reason }: NotUploaded): Promise<void> {
    const isTheirs = reason !== 'stopped' && reason !== 'cut_off' && (await isThere());
    const tries = isTheirs ? before + 1 : before;
    const isStuck = tries >= TIMES_NOT_UPLOADED;
    const problem = { status: 0, code: 'not_uploaded', message: 'The photo did not arrive' };
    await save(id, (entry) => ({
      ...entry,
      isUnclear: false,
      tries,
      ...(isStuck && { state: 'stuck', problem }),
    }));
    if (isTheirs) resting.set(id, waitFor(AGAIN_MS));
    if (reason === 'cut_off') {
      cutOffs.set(id, (cutOffs.get(id) ?? 0) + 1);
      pause('photos', waitFor(longer(failures.photos, CUT_OFF_MS)));
      failures.photos += 1;
    }
  }

  async function settle(
    entry: Entry,
    itemId: string,
    verdict: Verdict,
    result: unknown,
  ): Promise<void> {
    const { id, isUnclear } = entry;
    const lane = entry.kind === 'photo' ? 'photos' : 'small';
    const now = new Date().toISOString();
    if (verdict.what !== 'later') failures[lane] = 0;
    switch (verdict.what) {
      case 'done':
        pause(lane, undefined);
        // The list comes first. When the phone is switched off in between, the same request goes out again at the next
        // start, and the API makes nothing twice. The other way round nobody would ever correct the list.
        if (entry.kind === 'add') {
          for (const route of entry.isForCollection ? ABOUT_COLLECTED : ABOUT_NEW)
            changed.add(route);
          await putItem(result as Answer<'POST /v1/items'>);
        }
        if (entry.kind === 'photo') changed.add('GET /v1/me/collection'); // its picture is being made
        if (entry.kind === 'sale') {
          for (const route of ABOUT_SALES) changed.add(route);
          await dropItem(itemId);
        }
        await changeAnyway((all) => {
          const waiting = all.find((one) => one.id === id && one.state === 'waiting');
          return waiting && finished(all, waiting, result, now);
        });
        return;
      case 'later': {
        const { tries } = verdict;
        await save(id, (one) => ({ ...one, isUnclear: verdict.isUnclear, tries }));
        if (tries > entry.tries) {
          resting.set(id, waitFor(verdict.waitMs));
          return;
        }
        const isSilent = result instanceof ApiError && result.status === 0;
        const most = isSilent ? NO_ANSWER_MS : STOPPED_MS;
        const waitMs = Math.max(verdict.waitMs, longer(failures[lane], most));
        failures[lane] += 1;
        // The API itself has said how long. Nothing but the time ends that.
        const isAsked = result instanceof ApiError && result.waitMs === waitMs;
        pause(lane, { ...waitFor(waitMs), ...(isAsked && { problem: problemOf(result) }) });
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
        if (isSold) await dropItem(itemId);
        const done = { state: 'done', doneAt: now, notes: ['not_available'] } as const;
        await save(id, (one) => ({ ...one, isUnclear, ...(isSold && done) }));
        if (!isSold) resting.set(id, waitFor(STOPPED_MS));
        return;
      }
      case 'stuck': {
        const { problem } = verdict;
        // What this phone knows about its cards is wrong. This card goes first, for the same reason as after a sale.
        const isGone = problem.code === 'already_sold' || problem.code === 'not_found';
        if (isGone) await dropItem(itemId);
        // After an error of ours it may be saved all the same. Whoever may not do it hears nothing about an earlier try.
        const mayBeSaved = problem.status >= 500 || (isUnclear && problem.status === 403);
        await save(id, (one) => ({ ...one, state: 'stuck', problem, isUnclear: mayBeSaved }));
        if (isGone) mustReload();
        return;
      }
      case 'stop':
        await save(id, (one) => ({ ...one, isUnclear }));
        pause(lane, { ...waitFor(STOPPED_MS), problem: verdict.problem });
        return;
      case 'sign_in': {
        await save(id, (one) => ({ ...one, isUnclear }));
        const problem = { status: 401, code: 'sign_in_required', message: '' };
        pause(lane, { ...waitFor(STOPPED_MS), problem });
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
    if (changed.size === 0) return;
    const routes = [...changed];
    changed.clear(); // once for all that went out together
    run(() => loadChanged(queries, routes));
  }
  /** The same promise for everybody who asks meanwhile. */
  function start(lane: Lane): Promise<void> {
    asked.add(lane);
    return (running[lane] ??= work(lane));
  }

  return {
    /** What is small, and then the photos, until nothing more can go out. */
    send: async (): Promise<void> => {
      await start('small');
      await start('photos');
    },
    /** Something tells us that it is worth a try. What the API has asked us to wait stays. */
    forgetConnection: () => {
      silence = undefined;
      for (const lane of ['small', 'photos'] as const) {
        if (pauses[lane]?.problem === undefined) pause(lane, undefined);
      }
    },
    stop: () => {
      hasEnded = true;
    },
  };
}
