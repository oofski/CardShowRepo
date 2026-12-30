import { endTesting, hasMoved, testing } from '../world.ts';
import { noteTime } from './clock.ts';
import type { Error as Refusal, Routes } from './schema.ts';

export type Route = keyof Routes;
export type GetRoute = Extract<Route, `GET ${string}`>;
/** Also a search with an email or a phone number in it. That goes in a body: servers between us write addresses down. */
export type ReadRoute = GetRoute | Extract<Route, `POST ${string}/search`>;
export type Input<R extends Route> = Routes[R]['input'];
export type Answer<R extends Route> = Routes[R]['answer'];

/**
 * Why there is no answer that the app can use. `code` is one of the API, or one of these two. offline: nothing came
 * back (status 0). unavailable: something came back, and not from our API. After both nobody knows what has happened.
 */
export class ApiError extends globalThis.Error {
  readonly route: Route;
  readonly status: number;
  readonly code: string;
  readonly details: Refusal['error']['details'];
  readonly requestId: string | undefined;
  readonly waitMs: number | undefined;
  /** The API did not take the sign-in, and it could not be renewed. So nothing was done, and the same can work soon. */
  readonly isUndone: boolean;

  constructor(
    route: Route,
    status: number,
    { code, message, details, requestId }: Partial<Refusal['error']> = {},
    waitMs?: number,
    isUndone = false,
  ) {
    super(message ?? 'No answer');
    this.name = 'ApiError';
    this.route = route;
    this.status = status;
    this.code = code ?? (status === 0 ? 'offline' : 'unavailable');
    this.details = details;
    this.requestId = requestId;
    this.waitMs = waitMs;
    this.isUndone = isUndone;
  }
}

export interface CallOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  /** Goes on when the page is closed. */
  keepalive?: boolean | undefined;
}

export type Call = <R extends Route>(
  route: R,
  ...rest: {} extends Input<R> ? [Input<R>?, CallOptions?] : [Input<R>, CallOptions?]
) => Promise<Answer<R>>;

/** The parts of a request that every route is made of. The types of the routes say which of them it has. */
interface Parts {
  path?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

/** Also ends with `signal`. AbortSignal.any() came to iPhones only with 17.4. */
function limited(ms: number, signal: AbortSignal | undefined): AbortSignal {
  if (signal?.aborted) return signal;
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', stop, { once: true });
  setTimeout(stop, ms);
  return controller.signal;
}

/**
 * Whether the person has signed out on all phones. The sign-in server can go on with such a sign-in. After every other
 * 401 the person stays signed in, or an API with a wrong setting would sign out everybody.
 */
async function isOver(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const answer: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  const { details = [] } = (answer as Partial<Refusal> | undefined)?.error ?? {};
  return details.some(({ issue }) => issue === 'signed_out');
}

export function createCall({
  apiUrl,
  token,
}: {
  apiUrl: string;
  /** The token of who is signed in. `refused` is one that the API did not take. isOver: nor will it take a new one. */
  token: (refused?: string, isOver?: boolean) => Promise<string | undefined>;
}): Call {
  async function send(
    route: Route,
    { path = {}, query = {}, body }: Parts,
    { signal, timeoutMs = 20_000, keepalive = false }: CallOptions,
    bearer: string | undefined,
  ): Promise<Response> {
    const [method = '', pattern = ''] = route.split(' ');
    const filled = pattern.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent(path[name] ?? ''),
    );
    // Here, so that nothing of the app can forget it. Every other address belongs to the real world.
    const now = testing();
    const world = now ? `/v1/testing/${now[now.side]}` : '/v1';
    const url = new URL(apiUrl + filled.replace('/v1', world));
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    // A list of cards goes out as it is. Everything else is JSON.
    const isText = typeof body === 'string';
    const askedAt = Date.now();
    try {
      const response = await fetch(url, {
        method,
        keepalive,
        headers: {
          ...(bearer !== undefined && { authorization: `Bearer ${bearer}` }),
          ...(body !== undefined && { 'content-type': isText ? 'text/csv' : 'application/json' }),
        },
        ...(body !== undefined && { body: isText ? body : JSON.stringify(body) }),
        signal: limited(timeoutMs, signal),
      });
      noteTime(response.headers.get('date'), askedAt);
      return response;
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError(route, 0);
    }
  }

  return async (route, ...[input = {}, options = {}]) => {
    // Signed in, a person counts for themselves on public routes too, and not for the whole hall.
    let bearer = await token();
    let response = await send(route, input, options, bearer);
    if (response.status === 401 && bearer !== undefined) {
      const next = (await isOver(response)) ? token(bearer, true) : token(bearer);
      bearer = await next.catch((error: unknown) => {
        // It was not possible to renew the sign-in, which is no reason to sign in again.
        const { status, waitMs } = error as { status?: number; waitMs?: number };
        throw new ApiError(route, status === 0 ? 0 : 503, {}, waitMs, true);
      });
      if (bearer !== undefined) {
        response = await send(route, input, options, bearer);
        if (await isOver(response)) await token(bearer, true);
      }
    }
    // The types of the answers come from the document of the API, and its tests keep them true.
    if (response.status === 204) return null as never;
    const answer: unknown = await response.json().catch(() => undefined);
    if (options.signal?.aborted) throw options.signal.reason;
    if (response.ok && answer !== undefined) return answer as never;
    const seconds = Number(response.headers.get('retry-after'));
    const refusal = (answer as Partial<Refusal> | undefined)?.error;
    // The second: this server has no testing mode any more. When another tab has begun anew, that is not over.
    const isEnd =
      refusal?.code === 'testing_over' || (refusal?.code === 'not_found' && route === 'GET /v1/me');
    if (isEnd && testing() && !hasMoved()) endTesting();
    throw new ApiError(route, response.status, refusal, seconds > 0 ? seconds * 1_000 : undefined);
  };
}
