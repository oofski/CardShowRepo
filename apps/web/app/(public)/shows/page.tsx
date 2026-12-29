import type { Metadata } from 'next';
import { connection } from 'next/server';

import { App } from '../../../src/app.tsx';
import { Empty } from '../../../src/parts/Empty.tsx';
import { hasQuery, type Query } from '../../../src/public/address.ts';
import { Shell, StillHeart } from '../../../src/public/Shell.tsx';
import { ShowPage } from '../../../src/public/shows.tsx';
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
  const { settings } = webConfig();
  const list = await lookUp('GET /v1/shows', {});
  if (list.state !== 'found') {
    await sendRobotsAway();
    return <App settings={settings} />;
  }
  if (hasQuery(await searchParams)) return <App settings={settings} />;
  const { shows } = list.data;
  const now = Date.now();
  const show =
    shows.find(({ isOn }) => isOn) ?? shows.find(({ isCancelled }) => !isCancelled) ?? shows[0];
  const page = handOver('/shows', `${TITLE} · ${settings.appName}`, [
    { route: 'GET /v1/shows', input: {}, found: list },
  ]);
  const first = (
    <Shell appName={settings.appName} title="Booths" tab="booths">
      {show === undefined ? (
        <Empty text="No show is planned yet." />
      ) : (
        <ShowPage show={show} shows={shows} now={now}>
          <div className="line">
            <h2 className="page-name">{show.name}</h2>
            <StillHeart isInTop />
          </div>
        </ShowPage>
      )}
    </Shell>
  );
  return <App settings={settings} first={first} page={page} />;
}
