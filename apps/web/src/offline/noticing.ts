import type { QueryClient } from '@tanstack/react-query';

import { ApiError, type Call } from '../api/call.ts';
import { lookAgain } from '../api/queries.ts';
import { run } from '../run.ts';

/**
 * How the queue and the copy ask the API. A refusal can say that the app knows something wrong about the person.
 * useAnswer() and useSend() notice that by themselves, and these two ask without them.
 */
export const noticing =
  (call: Call, queries: QueryClient): Call =>
  async (route, ...rest) => {
    try {
      return await call(route, ...rest);
    } catch (error) {
      if (error instanceof ApiError) lookAgain(queries, error);
      // The card is gone, or somebody works for another shop only.
      if (error instanceof ApiError && error.code === 'not_found') {
        run(() => queries.invalidateQueries({ queryKey: ['GET /v1/me'] }));
      }
      throw error;
    }
  };
