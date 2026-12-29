import { useSyncExternalStore } from 'react';

import { readMe } from '../kept.ts';
import {
  type Answer,
  ApiError,
  type Call,
  type CallOptions,
  type Input,
  type Route,
} from './call.ts';

/**
 * What the API wants from a person before it does what they asked for. The app opens the sheet for it over the page, and
 * the same request goes out again afterwards.
 */
export type Need = 'code' | 'confirm';

let open: { need: Need; promise: Promise<boolean>; end: (isDone: boolean) => void } | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** Which sheet helps after this refusal. */
export function needOf(error: unknown): Need | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === 'second_factor_required') return 'code';
  // On a bad connection nobody knows the level yet, and the sheet asks for it.
  const level = readMe<Answer<'GET /v1/me'>>()?.verificationLevel ?? 0;
  // Whoever has confirmed both lacks the ID and payout check, which is a page of its own.
  return error.code === 'verification_required' && level === 0 ? 'confirm' : undefined;
}

/** call() for a person who looks at the page. */
export async function callFor<R extends Route>(
  call: Call,
  route: R,
  input: Input<R>,
  options: CallOptions = {},
): Promise<Answer<R>> {
  // With a route that is not known yet, TypeScript cannot say which answer belongs to it.
  const send = async () => (await call<Route>(route, input, options)) as Answer<R>;
  try {
    return await send();
  } catch (error) {
    const need = needOf(error);
    if (need === undefined || !(await askFor(need))) throw error;
    return send();
  }
}

/** Resolves when the person is ready (true) or has closed the sheet. Several requests share one sheet. */
export function askFor(need: Need): Promise<boolean> {
  if (open !== undefined) return open.need === need ? open.promise : Promise.resolve(false);
  let end: (isDone: boolean) => void = () => {};
  const promise = new Promise<boolean>((resolve) => {
    end = (isDone) => {
      open = undefined;
      tell();
      resolve(isDone);
    };
  });
  open = { need, promise, end };
  tell();
  return promise;
}

/** The sheet that is open. */
export const presentNeed = () => open;

export function useNeed() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    presentNeed,
    () => undefined,
  );
}
