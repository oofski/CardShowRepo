import { permanentRedirect } from 'next/navigation';

/** What a page of Next gets of an address. */
export type Query = Record<string, string | string[] | undefined>;

/** Whether something can be an id of ours. Everything else is not here, and nobody has to ask the API for it. */
export const isId = (text: string): boolean =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);

/** It shows a part of a page, or a mail has added something to the link. The app reads it, and the server does not. */
export const hasQuery = (query: Query): boolean => Object.keys(query).length > 0;

/**
 * Leads to the one address of something: two cards that are the same were joined, or somebody has typed an id in capital
 * letters.
 */
export function goToOnlyAddress(folder: string, asked: string, id: string, query: Query): void {
  if (id === asked) return;
  const pairs = Object.entries(query).flatMap(([name, values = []]) =>
    [values].flat().map((value) => [name, value]),
  );
  permanentRedirect(`${folder}/${id}${hasQuery(query) ? `?${new URLSearchParams(pairs)}` : ''}`);
}
