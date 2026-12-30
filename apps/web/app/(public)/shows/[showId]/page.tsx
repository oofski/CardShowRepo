import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import { App } from '../../../../src/app.tsx';
import { goToOnlyAddress, hasQuery, isId, type Query } from '../../../../src/public/address.ts';
import { Shell } from '../../../../src/public/Shell.tsx';
import { descriptionOf, ShowPage } from '../../../../src/public/shows.tsx';
import { FIND_HERE } from '../../../../src/public/ShowParts.tsx';
import { describe } from '../../../../src/server/describe.ts';
import { handOver } from '../../../../src/server/hand-over.ts';
import { lookUp, sendRobotsAway } from '../../../../src/server/public-api.ts';
import { webConfig } from '../../../../src/server/settings.ts';

interface Props {
  params: Promise<{ showId: string }>;
  searchParams: Promise<Query>;
}

async function look({ params }: Props) {
  await connection();
  const { showId } = await params;
  if (!isId(showId)) notFound();
  const input = { path: { showId } };
  const [show, list] = await Promise.all([
    lookUp('GET /v1/shows/{showId}', input),
    lookUp('GET /v1/shows', {}),
  ]);
  return { showId, input, show, list };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { show } = await look(props);
  return show.state === 'found' ? describe(descriptionOf(show.data)) : {};
}

export default async function OneShowPage(props: Props) {
  const { settings, site } = webConfig();
  const query = await props.searchParams;
  const { showId, input, show, list } = await look(props);
  if (show.state === 'gone') notFound();
  if (show.state === 'unknown') {
    await sendRobotsAway();
    return <App settings={settings} />;
  }
  goToOnlyAddress('/shows', showId, show.data.id, query);
  if (hasQuery(query)) return <App settings={settings} />;
  const now = Date.now();
  const { path, title } = descriptionOf(show.data);
  const page = handOver(path, `${title} · ${settings.appName}`, [
    { route: 'GET /v1/shows/{showId}', input, found: show },
    { route: 'GET /v1/shows', input: {}, found: list },
  ]);
  const { isOn, isOver, isCancelled } = show.data;
  const first = (
    <Shell
      appName={settings.appName}
      tab="booths"
      back="/shows"
      {...(isOn && !isOver && !isCancelled && { find: FIND_HERE, showId })}
    >
      <ShowPage
        show={show.data}
        shows={list.state === 'found' ? list.data.shows : []}
        now={now}
        appUrl={site.appUrl}
        path={`/shows/${showId}`}
      />
    </Shell>
  );
  return <App settings={settings} first={first} page={page} />;
}
