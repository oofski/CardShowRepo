import { headers } from 'next/headers';
import { cache } from 'react';

import type { Answer, Input, ReadRoute } from '../api/call.ts';
import { IN_A_CROWD } from './connections.ts';
import { createReader, type Found, pathOf } from './reader.ts';
import { webConfig } from './settings.ts';

export type { Found } from './reader.ts';
export type Settings = Answer<'GET /v1/settings'>;

/** Cubot makes phones. */
const ROBOT = /(?<!cu)bot\b|spider|crawler|externalhit/i;
const isForRobot = async () => ROBOT.test((await headers()).get('user-agent') ?? '');

let reader: ReturnType<typeof createReader> | undefined;

/** The title and the page itself see the same answer, however long it takes to make them. */
const readOnce = cache(async (path: string) => {
  reader ??= createReader(webConfig().settings.apiUrl); // not while Next builds: there are no settings yet
  return reader(path, await isForRobot());
});

/**
 * What the API tells a stranger. Never throws, and takes 0.6 seconds at most.
 *
 *   const show = await lookUp('GET /v1/shows/{showId}', { path: { showId } });
 *   if (show.state === 'gone') notFound();
 */
export async function lookUp<R extends ReadRoute>(
  route: R,
  input: Input<R>,
): Promise<Found<Answer<R>>> {
  const path = pathOf(route, input);
  if (path === undefined) return { state: 'gone' };
  // The settings are small, and each page of the website has them.
  if (route !== 'GET /v1/settings' && (await headers()).has(IN_A_CROWD))
    return { state: 'unknown' };
  // The types of the answers come from the document of the API, and its tests keep them true.
  return (await readOnce(path)) as Found<Answer<R>>;
}

let lastSettings: Settings | undefined;
/** The last good answer, however old. undefined: the API has never answered this server. */
export async function presentSettings(): Promise<Settings | undefined> {
  const found = await lookUp('GET /v1/settings', {});
  if (found.state === 'found') lastSettings = found.data;
  return lastSettings;
}

/**
 * For a page without its main answer. People get the empty frame, and the app asks for itself. A search engine would keep
 * that frame in place of the page, so it gets an error and comes again.
 */
export async function sendRobotsAway(): Promise<void> {
  if (await isForRobot()) throw new Error('There is no answer of the API for a robot');
}
