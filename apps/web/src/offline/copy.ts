import type { Answer, ApiError } from '../api/call.ts';

export type Item = Answer<'GET /v1/items/{itemId}'>;

export interface Copy {
  /** Unsold items of the chosen shop, the newest first. What waits on this phone is not laid over them. */
  items: readonly Item[];
  /** Milliseconds since 1970. 0 = nothing was ever loaded on this phone. */
  loadedAt: number;
  isLoading: boolean;
  /** Why the last try did not work. <Old by={copy} /> says it above the list. */
  error: ApiError | null;
  /** Loads it again, for example after already_sold. */
  reload: () => void;
}

/** Not built yet. The own inventory on this phone, which can be looked through without a connection. */
export function useCopy(): Copy {
  return NOTHING;
}
const NOTHING: Copy = {
  items: [],
  loadedAt: 0,
  isLoading: false,
  error: null,
  reload: () => {},
};

/** Puts the answer to an own change into the copy, so that nobody sees the old price. */
export async function putItem(_item: Item): Promise<void> {}

/** For a sign-out: empties the copy, unless it belongs to this person. */
export async function forgetCopy(_exceptFor: string | undefined): Promise<void> {}
