import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import { type Answer, ApiError, type Input, type ReadRoute, type Route } from './call.ts';
import { callFor } from './needs.ts';
import { lookAgain } from './queries.ts';
import { mayPass, repeat } from './repeat.ts';

/** Where the API takes a clientId, it has to be there. Without it a lost answer would do the same thing twice. */
type Sent<R extends Route> =
  Input<R> extends { body: infer Body }
    ? 'clientId' extends keyof Body
      ? Input<R> & { body: { clientId: string } }
      : Input<R>
    : Input<R>;

export type Result<R extends Route> =
  | { answer: Answer<R>; error?: undefined }
  | { answer?: undefined; error: ApiError };

export interface Send<R extends Route> {
  route: R;
  /** Never throws. While a request is on its way, a second tap gets the result of the first. */
  send: (input: Sent<R>) => Promise<Result<R>>;
  isSending: boolean;
  /** Why it did not work, or not yet, see goesOnAt. */
  error: ApiError | undefined;
  /** It goes on by itself at this time. Milliseconds since 1970, by the clock of this phone. */
  goesOnAt: number | undefined;
  /** For the body. It stays the same until there is a clear yes or no. The answer says what was saved under it first. */
  clientId: string;
}

/**
 * Sends something, and again when no answer came. Afterwards it loads what is written in `refresh` again, also after a
 * refusal, because then the page was out of date. 'GET /v1/me' stands for everything about the person: see useWho().
 */
export function useSend<R extends Route>(
  route: R,
  { refresh = [] }: { refresh?: readonly ReadRoute[] } = {},
): Send<R> {
  const { call } = useServices();
  const queries = useQueryClient();
  const [clientId, setClientId] = useState(() => crypto.randomUUID());
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [goesOnAt, setGoesOnAt] = useState<number>();
  const running = useRef<Promise<Result<R>>>(undefined);

  async function begin(input: Input<R>): Promise<Result<R>> {
    setSending(true);
    setError(undefined);
    let result: Result<R>;
    try {
      const answer = await repeat(
        () => callFor(call, route, input),
        (wait) => {
          setGoesOnAt(wait?.goesOnAt);
          // Nobody can read what is over after a second.
          if (wait === undefined || wait.goesOnAt - Date.now() > 2_500) setError(wait?.error);
        },
      );
      result = { answer };
    } catch (reason) {
      result = { error: reason instanceof ApiError ? reason : new ApiError(route, 0) };
      setError(result.error);
      lookAgain(queries, result.error);
    }
    // Without a clear yes or no, the next tap has to send the same id, or the same thing is done twice.
    if (result.error === undefined || !mayPass(result.error)) setClientId(crypto.randomUUID());
    if (result.error?.code !== 'offline') {
      const reload = () =>
        queries.invalidateQueries({
          predicate: ({ queryKey }) => refresh.some((one) => one === queryKey[0]),
        });
      // Whoever has just got an account or a shop goes on to a page that is only for people who have one.
      if (refresh.includes('GET /v1/me')) await reload();
      else run(reload);
    }
    setSending(false);
    running.current = undefined;
    return result;
  }

  return {
    route,
    send: (input) => (running.current ??= begin(input as Input<R>)), // Sent<R> only asks for more
    isSending,
    error,
    goesOnAt,
    clientId,
  };
}
