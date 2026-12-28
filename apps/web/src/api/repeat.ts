import { ApiError, type Route } from './call.ts';

/** Each of them makes something new every time. After a lost answer nobody knows whether it did, so a person has to look. */
export const ONCE: ReadonlySet<Route> = new Set<Route>([
  'POST /v1/shows',
  'POST /v1/sales/{saleId}/evidence',
  'POST /v1/items/import',
  'POST /v1/admin/cards/import',
  'POST /v1/me/payment-methods',
  'POST /v1/subscriptions',
  'POST /v1/subscriptions/portal',
]);

const TIMES = 3;
/** Nobody watches a button for longer. */
const LONGEST_WAIT = 60_000;

/** Whether the request may have arrived although we have no answer. */
export const isUnclear = ({ status, code, isUndone }: ApiError): boolean =>
  !isUndone && status !== 429 && (status === 0 || status === 503 || code === 'unavailable');

/** Whether the same request can work in a moment, without anybody doing something else. */
export const mayPass = (error: ApiError): boolean =>
  isUnclear(error) || error.isUndone || error.status === 429 || error.status >= 500;

/** Milliseconds until the same request goes out again. undefined = only when the person says so. */
export function waitBefore(error: ApiError, tries: number): number | undefined {
  const { route, status, waitMs, isUndone } = error;
  const mayGoAgain =
    status === 429 || // nothing was done
    isUndone ||
    (isUnclear(error) && !ONCE.has(route)) ||
    (status === 500 && route.startsWith('GET '));
  if (!mayGoAgain || tries >= TIMES || (waitMs ?? 0) > LONGEST_WAIT) return undefined;
  if (status === 0 && navigator.onLine === false) return undefined; // the phone itself says so
  return waitMs ?? 1_000 * 2 ** tries * (0.5 + Math.random());
}

/**
 * Sends until there is an answer, 3 times more at most. It is the same request each time, with the same clientId, so
 * what has arrived once is not done twice.
 */
export async function repeat<T>(
  send: () => Promise<T>,
  onWait: (wait: { goesOnAt: number; error: ApiError } | undefined) => void = () => {},
): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const wait = waitBefore(error, tries);
      if (wait === undefined) throw error;
      const goesOnAt = Date.now() + wait;
      onWait({ goesOnAt, error });
      await new Promise((resolve) => setTimeout(resolve, wait));
      onWait(undefined);
      // The phone was in a pocket. What was meant an hour ago must not go out when somebody unlocks it.
      if (Date.now() - goesOnAt > LONGEST_WAIT) throw error;
    }
  }
}

/**
 * After version_conflict: which of the values that we wanted are not there. None: the change was our own, and its
 * answer got lost. `now` is the thing as it was just loaded again. What is undefined was not asked for.
 */
export function notThere<T extends object>(
  wanted: { [Name in keyof T]?: T[Name] | undefined },
  now: T,
): (keyof T)[] {
  const names = Object.keys(wanted) as (keyof T)[]; // Object.keys() does not know the type of its own object
  return names.filter(
    (name) =>
      wanted[name] !== undefined && JSON.stringify(wanted[name]) !== JSON.stringify(now[name]),
  );
}
