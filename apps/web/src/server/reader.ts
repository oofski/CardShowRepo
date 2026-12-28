import type { ReadRoute } from '../api/call.ts';

/** What the web server knows of something public. */
export type Found<T> =
  | { state: 'found'; data: T; askedAt: number }
  /** The API has nothing there, and never says why. */
  | { state: 'gone' }
  /** No good answer in time. */
  | { state: 'unknown' };

const KEPT_MS = 5_000;
/** For each request, and for whoever waits for one. */
const PATIENCE_MS = 600;
/** In KEPT_MS. All visitors have one address for the API: ours. Four web servers stay below its limit for an address. */
export const MOST_REQUESTS = 100;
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

interface Request {
  /** Infinity until it has had its turn. */
  askedAt: number;
  /** How many still wait for it. */
  waiting: number;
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
  /** All that count for MOST_REQUESTS. */
  let sent: Request[] = [];
  /** In a row. */
  let failures = 0;
  let pausedUntil = 0;
  let lastSearch: Promise<unknown> = Promise.resolve();

  const isPaused = () => failures >= FAILURES && now() < pausedUntil;
  const isOld = ({ askedAt }: Request) => askedAt + KEPT_MS <= now();

  async function send(path: string): Promise<Found<unknown>> {
    const askedAt = Date.now();
    // Whoever comes while this one finds out whether the API is back does not wait with it.
    pausedUntil = now() + PAUSE_MS;
    try {
      const answer = await fetch(apiUrl + path, {
        cache: 'no-store',
        redirect: 'error',
        headers: { accept: 'application/json', 'user-agent': 'card-show-web' },
        signal: AbortSignal.timeout(PATIENCE_MS),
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
    }
  }

  /** undefined: not now. */
  function begin(path: string): Request | undefined {
    sent = sent.filter((one) => !isOld(one));
    for (const [old, one] of kept) if (isOld(one)) kept.delete(old);
    if (sent.length >= MOST_REQUESTS || isPaused()) return undefined;

    const take = async () => {
      // Nobody waits any more, or the API has gone away meanwhile. That one had no turn says nothing about the API.
      const isOver = request.waiting === 0 || isPaused();
      request.askedAt = isOver ? -Infinity : now();
      const found = isOver ? UNKNOWN : await send(path);
      if (found === UNKNOWN && kept.get(path) === request) kept.delete(path);
      return found;
    };
    // A search is what takes the API longest, so there is only ever one of ours.
    const isSearch = /^\/v1\/listings(?:\?|$)/.test(path);
    const turn = isSearch ? lastSearch : Promise.resolve();
    const request: Request = { askedAt: Infinity, waiting: 0, answer: turn.then(take) };
    if (isSearch) lastSearch = request.answer;
    kept.set(path, request);
    sent.push(request);
    return request;
  }

  /** Never throws. What somebody no longer waits for goes on, and is there for the next one. */
  return async function read(path: string): Promise<Found<unknown>> {
    const known = kept.get(path);
    const request = known === undefined || isOld(known) ? begin(path) : known;
    if (request === undefined) return UNKNOWN;
    request.waiting += 1;
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<Found<unknown>>((resolve) => {
      timer = setTimeout(resolve, PATIENCE_MS, UNKNOWN);
    });
    const found = await Promise.race([request.answer, patience]);
    clearTimeout(timer);
    request.waiting -= 1;
    return found;
  };
}
