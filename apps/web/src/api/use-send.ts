import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { loadLater } from '../later.ts';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import { type Answer, ApiError, type Input, type ReadRoute, type Route } from './call.ts';
import { callFor } from './needs.ts';
import { loadChanged, lookAgain } from './queries.ts';
import { mayPass, repeat } from './repeat.ts';
import { keyOf, noteAnswered, noteSent } from './unanswered.ts';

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
  /**
   * Never throws. While a request is on its way, a second tap with the same input gets the result of the first.
   * Something else is a thing of its own, which goes out after it.
   */
  send: (input: Sent<R>) => Promise<Result<R>>;
  isSending: boolean;
  /** Why the last one did not work, or not yet, see goesOnAt. */
  error: ApiError | undefined;
  /** It goes on by itself at this time. Milliseconds since 1970, by the clock of this phone. */
  goesOnAt: number | undefined;
  /** For the body. It stays the same until there is a clear yes or no. The answer says what was saved under it first. */
  clientId: string;
}

/** Whoever has a copy has this file already. */
const reloadCopy = async () => (await loadLater(() => import('../offline/copy.ts'))).mustReload();

const idOf = (input: unknown) => (input as { body?: { clientId?: string } }).body?.clientId;
const withId = <I>(input: I, clientId: string): I => {
  const { body } = input as { body?: object };
  return { ...input, body: { ...body, clientId } };
};

/**
 * Sends something, and again when no answer came. Afterwards it loads what is written in `refresh` again, also when it
 * did not work, because the page was out of date or nobody knows what has arrived. 'GET /v1/me' stands for everything
 * about the person: see useWho(). 'GET /v1/items' stands for the inventory on this phone, with its holds and tables: see
 * useCopy(). `timeoutMs`: for something large, which bad Wi-Fi does not carry in 20 seconds.
 */
export function useSend<R extends Route>(
  route: R,
  { refresh = [], timeoutMs }: { refresh?: readonly ReadRoute[]; timeoutMs?: number } = {},
): Send<R> {
  const { call } = useServices();
  const queries = useQueryClient();
  const [clientId, setClientId] = useState<string>(() => crypto.randomUUID());
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [goesOnAt, setGoesOnAt] = useState<number>();
  const last = useRef<{ key: string; result: Promise<Result<R>> }>(undefined);

  async function begin(input: Input<R>, key: string): Promise<Result<R>> {
    setError(undefined);
    const ownId = idOf(input);
    const sentId = ownId && noteSent(key, ownId);
    const sent = sentId ? withId(input, sentId) : input;
    let result: Result<R>;
    try {
      const answer = await repeat(
        () => callFor(call, route, sent, { timeoutMs }),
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
    const isClear = result.error === undefined || !mayPass(result.error);
    if (isClear && sentId) noteAnswered(sentId);
    setClientId(isClear || !sentId ? crypto.randomUUID() : sentId);
    const reload = () => loadChanged(queries, refresh);
    if (refresh.includes('GET /v1/items')) run(reloadCopy);
    // Whoever has just got an account or a shop goes on to a page that is only for people who have one.
    if (refresh.includes('GET /v1/me') && result.error?.code !== 'offline') await reload();
    else run(reload);
    return result;
  }

  function send(input: Input<R>): Promise<Result<R>> {
    const key = keyOf(route, input);
    const before = last.current;
    if (before?.key === key) return before.result;
    // Something else needs an id of its own. The one that the page knows belongs to what is on its way.
    const other = before && idOf(input) ? withId(input, crypto.randomUUID()) : input;
    const result = before ? before.result.then(() => begin(other, key)) : begin(input, key);
    const mine = { key, result };
    last.current = mine;
    setSending(true);
    run(async () => {
      await result;
      if (last.current !== mine) return;
      last.current = undefined;
      setSending(false);
    });
    return result;
  }

  return { route, send, isSending, error, goesOnAt, clientId };
}
