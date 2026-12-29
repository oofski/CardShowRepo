import type { ReadRoute } from '../api/call.ts';

/** What the web server knows of something public. */
export type Found<T> =
  /** Everybody who asks gets the same object, so nobody may change what is in it. */
  | { state: 'found'; data: T; askedAt: number }
  /** The API has nothing there, and never says why. */
  | { state: 'gone' }
  /** No good answer in time. */
  | { state: 'unknown' };

const KEPT_MS = 5_000;
/** For each request, and for whoever waits for one. */
const PATIENCE_MS = 600;
const STEP_MS = 100;
/** In KEPT_MS. All visitors have one address for the API: ours. Four web servers stay below its limit for an address. */
export const MOST_REQUESTS = 100;
/**
 * From so many requests in KEPT_MS on, one more does not go out. A search engine that opens many pages leaves a share for
 * people. The cards on a page come with a search, and the page itself is worth more than they are.
 */
const MOST = {
  everybody: { page: MOST_REQUESTS, search: 90 },
  robots: { page: 70, search: 50 },
};
const TELL_AGAIN_MS = 60_000;
const FAILURES = 3;
const PAUSE_MS = 5_000;

const GONE = { state: 'gone' } as const;
const UNKNOWN = { state: 'unknown' } as const;

/** The parts of a request that every route is made of. The types of the routes say which of them it has. */
interface Parts {
  path?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
}

/** The address of a request. undefined when an id cannot be one, or "../me" would lead to another route. */
export function pathOf(route: ReadRoute, { path = {}, query = {} }: Parts): string | undefined {
  if (!Object.values(path).every((id) => /^[\w-]+$/.test(id))) return undefined;
  const filled = route
    .slice('GET '.length)
    .replaceAll(/\{(\w+)\}/g, (_, name: string) => path[name] ?? '');
  const asked = Object.entries(query).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, String(value)]],
  );
  return asked.length === 0 ? filled : `${filled}?${new URLSearchParams(asked)}`;
}

/** Another server than our API can answer for it, such as that of the host while there is none. */
const isRefusal = (answer: unknown) =>
  typeof (answer as { error?: { code?: unknown } } | null)?.error?.code === 'string';

/**
 * Calls `end` after PATIENCE_MS, unless somebody calls what it gives back. When 200 people open a link at once, this server
 * draws pages for a second and reads no answer meanwhile. One timer would be over before it has looked at what has arrived,
 * and the API would seem to be away. So the time is cut into steps, between which it looks, and one that took a second
 * counts like any other.
 */
function beginPatience(end: () => void): () => void {
  let left = PATIENCE_MS / STEP_MS;
  const timer = setInterval(() => {
    left -= 1;
    if (left > 0) return;
    clearInterval(timer);
    end();
  }, STEP_MS);
  return () => clearInterval(timer);
}

interface Request {
  /** When it went out. Infinity until it has had its turn. */
  askedAt: number;
  /** How many still wait for it. */
  waiting: number;
  /** Until a person waits for it too. */
  isForRobot: boolean;
  answer: Promise<Found<unknown>>;
}

/**
 * Asks the API as a stranger, for the pages that everybody sees. However many people and robots come, the API feels little
 * of it, and nobody waits for long when it is away.
 *
 * `now` is a clock that only goes forward, or an answer could stay for as long as somebody has set the time back.
 */
export function createReader(apiUrl: string, now = () => performance.now()) {
  /** By address, with those that are on their way. */
  const kept = new Map<string, Request>();
  /** When each of the last ones went out. One that waits for its turn costs the API nothing, so it is not here. */
  let sent: { time: number; isForRobot: boolean }[] = [];
  /** In a row. */
  let failures = 0;
  let pausedUntil = 0;
  let lastSearch: Promise<unknown> = Promise.resolve();
  let toldAt = -Infinity;

  const isOld = (askedAt: number) => askedAt + KEPT_MS <= now();
  /** The API is away, or has had enough from us. */
  function isPaused(isForRobot: boolean, isSearch: boolean): boolean {
    if (failures >= FAILURES && now() < pausedUntil) return true;
    sent = sent.filter(({ time }) => !isOld(time));
    const kind = isSearch ? 'search' : 'page';
    const ofRobots = sent.filter((one) => one.isForRobot).length;
    const isUsedUp =
      sent.length >= MOST.everybody[kind] || (isForRobot && ofRobots >= MOST.robots[kind]);
    if (!isUsedUp) return false;
    if (!isSearch && toldAt + TELL_AGAIN_MS <= now()) {
      toldAt = now();
      process.stderr.write(
        'The website asks the API as often as it may, so some pages go without its answer.\n',
      );
    }
    return true;
  }

  async function send(path: string, isForRobot: boolean): Promise<Found<unknown>> {
    const askedAt = Date.now();
    sent.push({ time: now(), isForRobot });
    // Whoever comes while this one finds out whether the API is back does not wait with it.
    pausedUntil = now() + PAUSE_MS;
    const connection = new AbortController();
    const stop = beginPatience(() => connection.abort());
    try {
      const answer = await fetch(apiUrl + path, {
        cache: 'no-store',
        redirect: 'error',
        headers: { accept: 'application/json', 'user-agent': 'card-show-web' },
        signal: connection.signal,
      });
      const data: unknown = await answer.json();
      const isGone = [400, 404].includes(answer.status) && isRefusal(data);
      if (!answer.ok && !isGone) throw new Error(`The API answered ${answer.status}`);
      if (failures >= FAILURES) process.stderr.write('The API answers again.\n');
      failures = 0;
      return isGone ? GONE : { state: 'found', data, askedAt };
    } catch {
      failures += 1;
      pausedUntil = now() + PAUSE_MS;
      if (failures === FAILURES) {
        process.stderr.write(
          'The API did not answer in time. The website does without it for now.\n',
        );
      }
      return UNKNOWN;
    } finally {
      stop();
    }
  }

  /** undefined: not now. */
  function begin(path: string, isForRobot: boolean): Request | undefined {
    for (const [old, { askedAt }] of kept) if (isOld(askedAt)) kept.delete(old);
    const isSearch = /^\/v1\/listings(?:\?|$)/.test(path);
    if (isPaused(isForRobot, isSearch)) return undefined;

    const take = async () => {
      // Nobody waits any more, or there is a pause meanwhile. That one had no turn says nothing about the API.
      const isOver = request.waiting === 0 || isPaused(request.isForRobot, isSearch);
      request.askedAt = isOver ? -Infinity : now();
      const found = isOver ? UNKNOWN : await send(path, request.isForRobot);
      if (found === UNKNOWN && kept.get(path) === request) kept.delete(path);
      return found;
    };
    // A search is what takes the API longest, so there is only ever one of ours.
    const turn = isSearch ? lastSearch : Promise.resolve();
    const request: Request = { askedAt: Infinity, waiting: 0, isForRobot, answer: turn.then(take) };
    if (isSearch) lastSearch = request.answer;
    kept.set(path, request);
    return request;
  }

  /** Never throws. What somebody no longer waits for goes on, and is there for the next one. */
  return async function read(path: string, isForRobot = false): Promise<Found<unknown>> {
    const known = kept.get(path);
    const request = known === undefined || isOld(known.askedAt) ? begin(path, isForRobot) : known;
    if (request === undefined) return UNKNOWN;
    request.waiting += 1;
    request.isForRobot &&= isForRobot;
    let stop = () => {};
    const late = new Promise<Found<unknown>>((resolve) => {
      stop = beginPatience(() => resolve(UNKNOWN));
    });
    const found = await Promise.race([request.answer, late]);
    stop();
    request.waiting -= 1;
    return found;
  };
}
