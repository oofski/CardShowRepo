import { useEffect, useState } from 'react';

import { cameBack, place } from '../../router.tsx';

/** The API takes no more in a search. */
const MOST_LETTERS = 100;

/**
 * What was searched in a list of people, by its place in the history, for the way back to it. It can be an email or a
 * phone number, so it is only in the memory of this page, which begins anew after signing out, and never in the address.
 */
const searched = new Map<number, string>();

/** The words of the search. A list that somebody opens anew begins without any. */
export function useSearched(): [q: string, search: (words: string) => void] {
  const [here] = useState(place);
  const [q, setQ] = useState(() => (cameBack() && searched.get(here)) || '');
  useEffect(() => {
    searched.set(here, q);
  }, [here, q]);
  return [q, (words) => setQ(words.slice(0, MOST_LETTERS))];
}
