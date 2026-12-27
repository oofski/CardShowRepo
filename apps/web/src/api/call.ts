import type { Error as Refusal, Routes } from './schema.ts';

export type Route = keyof Routes;
export type Input<R extends Route> = Routes[R]['input'];
export type Answer<R extends Route> = Routes[R]['answer'];

/** Why the app got no answer that it can use. `code` is one of the API, or one of these two. */
export class ApiError extends globalThis.Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;
  readonly details: Refusal['error']['details'];
  /** Milliseconds. */
  readonly waitMs: number | undefined;
  constructor(
    status: number,
    { code, message, requestId, details }: Partial<Refusal['error']>,
    waitMs?: number,
  ) {
    super(message ?? 'No answer');
    this.name = 'ApiError';
    this.status = status;
    this.code = code ?? (status === 0 ? 'offline' : 'unavailable');
    this.requestId = requestId;
    this.details = details;
    this.waitMs = waitMs;
  }
}

export interface CallOptions {
  apiUrl: string;
  token: (refused?: string) => Promise<string | undefined>;
}

export function createCall({ apiUrl, token }: CallOptions) {
  async function send(
    route: Route,
    input: { path?: object; query?: object; body?: unknown },
    signal: AbortSignal | undefined,
    sent: string | undefined,
  ): Promise<Response> {
    const [method = '', path = ''] = route.split(' ');
    const values = new Map(Object.entries(input.path ?? {}));
    const url = new URL(
      apiUrl +
        path.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
          encodeURIComponent(String(values.get(name))),
        ),
    );
    for (const [name, value] of Object.entries(input.query ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));
    const isText = typeof input.body === 'string';
    const body = isText ? (input.body as string) : JSON.stringify(input.body);
    const limit = AbortSignal.timeout(20_000);
    try {
      return await fetch(url, {
        method,
        headers: {
          ...(sent !== undefined && { authorization: `Bearer ${sent}` }),
          ...(input.body !== undefined && {
            'content-type': isText ? 'text/csv' : 'application/json',
          }),
        },
        ...(input.body !== undefined && { body }),
        signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError(0, { message: 'No connection' });
    }
  }

  return async function call<R extends Route>(
    route: R,
    ...[input, signal]: {} extends Input<R> ? [Input<R>?, AbortSignal?] : [Input<R>, AbortSignal?]
  ): Promise<Answer<R>> {
    let sent = await token();
    let response = await send(route, input ?? {}, signal, sent);
    if (response.status === 401 && sent !== undefined) {
      sent = await token(sent);
      if (sent !== undefined) response = await send(route, input ?? {}, signal, sent);
    }
    if (response.status === 204) return null as Answer<R>;
    const answer: unknown = await response.json().catch(() => undefined);
    if (response.ok && answer !== undefined) return answer as Answer<R>;
    const seconds = Number(response.headers.get('retry-after'));
    throw new ApiError(
      response.status,
      (answer as Refusal | undefined)?.error ?? {},
      seconds > 0 ? seconds * 1_000 : undefined,
    );
  };
}
export type Call = ReturnType<typeof createCall>;
