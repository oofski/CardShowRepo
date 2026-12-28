import type { QueryClient } from '@tanstack/react-query';

import type { ReadRoute } from './api/call.ts';

/** What the web server has looked up as a stranger for the page that somebody opens, so that the app need not ask again. */
export interface FirstPage {
  path: string;
  title: string;
  /** Of the oldest answer, in milliseconds. No time, because the clock of the phone can be wrong. */
  age: number;
  answers: {
    route: ReadRoute;
    /** Exactly that of the app, or the answer is for a question that nobody asks. */
    input: unknown;
    data: unknown;
    /** The first page of a long list, for useList(). */
    isList?: true;
    /** For the first look only: the app asks again at once. */
    isOld?: true;
  }[];
}

/** `loadedAt`: when the page has arrived, by the clock of this phone. */
export function fill(queries: QueryClient, { answers, age }: FirstPage, loadedAt: number): void {
  for (const { route, input, data, isList, isOld } of answers) {
    const queryKey = [route, input];
    const known = isList ? { pages: [data], pageParams: [undefined] } : data;
    queries.setQueryData(queryKey, known, { updatedAt: loadedAt - age });
    if (isOld) queries.getQueryCache().find({ queryKey, exact: true })?.invalidate();
  }
}
