import type { Metadata } from 'next';
import { connection } from 'next/server';

import { App } from '../../../src/app.tsx';
import { Empty } from '../../../src/parts/Empty.tsx';
import { hasQuery, type Query } from '../../../src/public/address.ts';
import { Shell } from '../../../src/public/Shell.tsx';
import { SeveralShows, ShowPage } from '../../../src/public/shows.tsx';
import { FIND_HERE } from '../../../src/public/ShowParts.tsx';
import { pickShow } from '../../../src/screens/home/show-now.ts';
import { describe } from '../../../src/server/describe.ts';
import { handOver } from '../../../src/server/hand-over.ts';
import { lookUp, sendRobotsAway } from '../../../src/server/public-api.ts';
import { webConfig } from '../../../src/server/settings.ts';

const TITLE = 'Card shows and their booths';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return describe({
    path: '/shows',
    title: TITLE,
    description: 'The next card shows, when they open, and which cards are there.',
    isIndexed: true,
  });
}

/** The show that is on or comes next, and all others. */
export default async function ShowsPage({ searchParams }: { searchParams: Promise<Query> }) {
  await connection();
  const { settings, site } = webConfig();
  const list = await lookUp('GET /v1/shows', {});
  if (list.state !== 'found') {
    await sendRobotsAway();
    return <App settings={settings} />;
  }
  if (hasQuery(await searchParams)) return <App settings={settings} />;
  const { shows } = list.data;
  const now = Date.now();
  // It does not know at which one this phone is.
  const { show: picked, several } = pickShow(shows, undefined);
  const show = picked ?? (several > 0 ? undefined : shows[0]);
  const isOn = show?.isOn === true && !show.isCancelled;
  const page = handOver('/shows', `${TITLE} · ${settings.appName}`, [
    { route: 'GET /v1/shows', input: {}, found: list },
  ]);
  const first = (
    <Shell
      appName={settings.appName}
      tab="booths"
      {...(isOn && { find: FIND_HERE, showId: show.id })}
    >
      {several > 0 ? (
        <SeveralShows shows={shows} now={now} />
      ) : show === undefined ? (
        <>
          <h1 className="sr">Show</h1>
          <Empty text="No show is planned yet." />
        </>
      ) : (
        <ShowPage show={show} shows={shows} now={now} appUrl={site.appUrl} path="/shows" />
      )}
    </Shell>
  );
  return <App settings={settings} first={first} page={page} />;
}
