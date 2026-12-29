import type { Answer, ReadRoute } from '../api/call.ts';
import { inForce } from '../legal.ts';
import { webConfig } from '../server/settings.ts';

/** For all requests together. A search engine waits for longer than a person, and the list of all cards takes its time. */
const PATIENCE_MS = 10_000;
const KEPT_MS = 10 * 60_000;
/** A search engine reads no more of one file. */
const MOST_ADDRESSES = 50_000;

/** Not with the reader of the pages: this is slower, and says nothing about whether the API is well. */
async function ask<R extends ReadRoute>(
  route: R,
  signal: AbortSignal,
  query = '',
): Promise<Answer<R>> {
  const { apiUrl } = webConfig().settings;
  const answer = await fetch(apiUrl + route.slice('GET '.length) + query, {
    cache: 'no-store',
    redirect: 'error',
    headers: { accept: 'application/json', 'user-agent': 'card-show-web' },
    signal,
  });
  if (!answer.ok) throw new Error(`The API answered ${answer.status}`);
  // The types of the answers come from the document of the API, and its tests keep them true.
  return (await answer.json()) as Answer<R>;
}

async function listShows(signal: AbortSignal): Promise<string[]> {
  const found: string[] = [];
  let after: string | null = null;
  do {
    const query: string = after === null ? '' : `?after=${encodeURIComponent(after)}`;
    const { shows, next } = await ask('GET /v1/shows', signal, query);
    found.push(...shows.map(({ id }) => `/shows/${id}`));
    after = next;
  } while (after !== null);
  return found;
}

/** The API can be a version behind for a moment. It says nothing about collections then. */
const pagesOf = (folder: string, names: readonly string[] = []) =>
  names.map((name) => `/${folder}/${name}`);

/** The addresses that may stand in a search engine. While the website is coming soon, nobody is to find the app yet. */
async function listAddresses(): Promise<string[]> {
  const { site, settings } = webConfig();
  const texts = (['terms', 'privacy'] as const).filter(
    (kind) => inForce(settings[kind], Date.now()) !== undefined,
  );
  const website = ['/', '/for-sellers', '/for-buyers', '/pricing'].concat(
    site.isOpen ? '/sign-up' : '/waitlist',
    texts.map((kind) => `/${kind}`),
  );
  if (!site.isOpen) return website;
  const signal = AbortSignal.timeout(PATIENCE_MS);
  const [shows, { cards, boxes, collections }] = await Promise.all([
    listShows(signal),
    ask('GET /v1/sitemap', signal),
  ]);
  return website.concat(
    '/shows',
    shows,
    pagesOf('cards', cards),
    pagesOf('boxes', boxes),
    pagesOf('collections', collections),
  );
}

async function make(): Promise<Uint8Array> {
  const { appUrl } = webConfig().site;
  const urls = (await listAddresses())
    .slice(0, MOST_ADDRESSES)
    .map((path) => `<url><loc>${appUrl}${path}</loc></url>\n`);
  return Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('')}</urlset>\n`,
  );
}

let last: Promise<Uint8Array> | undefined;
let madeAt = 0;
/** Made once in ten minutes, however many ask. One that did not work is not kept. */
export function sitemap(): Promise<Uint8Array> {
  if (last === undefined || performance.now() - madeAt > KEPT_MS) {
    const making = make();
    making.catch(() => {
      if (last === making) last = undefined;
    });
    last = making;
    madeAt = performance.now();
  }
  return last;
}

const PART_BYTES = 64 * 1024;
/**
 * The same bytes for everybody. A Response would copy them for each reader, several megabytes, and hold the copy for as
 * long as somebody does not read. So each gets the next small part once the one before has left.
 */
export function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(bytes.subarray(at, at + PART_BYTES));
        at += PART_BYTES;
        if (at >= bytes.length) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}
