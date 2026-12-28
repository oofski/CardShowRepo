import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Answer, ApiError, Input } from '../../api/call.ts';
import { callFor } from '../../api/needs.ts';
import { askAgain } from '../../api/queries.ts';
import type { Message } from '../../api/schema.ts';
import { type AskedList, pauseOf } from '../../api/use-answer.ts';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { joinMessages } from './join-messages.ts';
import { WATCH_MS } from './watched.ts';

const ROUTE = 'GET /v1/threads/{threadId}/messages';
type Conversation = Answer<typeof ROUTE>;
/** So many at first, and for each step back. */
const PAGE = 30;

export interface AskedConversation extends Omit<AskedList<unknown>, 'data'> {
  data: Conversation | undefined;
  /** An own message, from the answer of the API. */
  add: (message: Message) => void;
}

/** One conversation without a gap: the last messages first, then only what is new, and older ones on demand. */
export function useConversation(threadId: string): AskedConversation {
  const { call } = useServices();
  const queries = useQueryClient();
  const path = { threadId };
  const key = [ROUTE, { path }];
  const known = () => queries.getQueryData<Conversation>(key);
  const ask = (query: NonNullable<Input<typeof ROUTE>['query']>, signal?: AbortSignal) =>
    callFor(call, ROUTE, { path, query }, { signal });
  /** Older ones can have arrived in the meantime, so this looks at what is there now. */
  const join = (answer: Conversation): Conversation => {
    const before = known();
    if (before === undefined || before.messages.length === 0) return answer;
    return { ...answer, messages: [...joinMessages(before.messages, answer.messages)] };
  };

  const result = useQuery<Conversation, ApiError>({
    queryKey: key,
    refetchInterval: ({ state }) => pauseOf(WATCH_MS, state),
    queryFn: async ({ signal }) => {
      const last = known()?.messages.at(-1)?.number;
      if (last === undefined) return ask({ limit: PAGE }, signal);
      let answer = await ask({ after: last, limit: 100 }, signal);
      while (answer.isMore) {
        // The phone was in a pocket for a day.
        const after = answer.messages.at(-1)?.number ?? last;
        const next = await ask({ after, limit: 100 }, signal);
        answer = { ...next, messages: [...answer.messages, ...next.messages] };
      }
      return join(answer);
    },
  });
  const { data, error, failureReason, dataUpdatedAt, isFetching } = result;
  const [older, setOlder] = useState<'none' | 'loading' | 'missing'>('none');

  async function loadOlder() {
    const first = known()?.messages[0]?.number;
    if (first === undefined) return;
    setOlder('loading');
    try {
      const answer = await ask({ before: first, limit: PAGE });
      queries.setQueryData<Conversation>(
        key,
        (now) => now && { ...now, messages: [...joinMessages(now.messages, answer.messages)] },
      );
      setOlder('none');
    } catch {
      setOlder('missing');
    }
  }

  const problem = error ?? (data === undefined ? failureReason : null);
  return {
    route: ROUTE,
    data,
    error: problem,
    isOld: data !== undefined && problem !== null,
    loadedAt: dataUpdatedAt,
    isLoading: isFetching,
    reload: () => run(() => askAgain(queries, key)),
    hasMore: (data?.messages[0]?.number ?? 1) > 1,
    isLoadingMore: older === 'loading',
    isMoreMissing: older === 'missing',
    loadMore: () => {
      if (older !== 'loading') run(loadOlder);
    },
    add: (message) =>
      queries.setQueryData<Conversation>(
        key,
        (now) => now && { ...now, messages: [...joinMessages(now.messages, [message])] },
      ),
  };
}
