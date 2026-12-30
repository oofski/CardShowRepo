import '../screens/collection/collection.css';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { App } from '../app.tsx';
import { Badge, CardBadges } from '../parts/Badge.tsx';
import { Empty } from '../parts/Empty.tsx';
import { Icon } from '../parts/icons.tsx';
import { countText } from '../screens/browse/filters.ts';
import {
  askFor,
  type Collection,
  collectionHref,
  collectionTitle,
} from '../screens/collection/words.ts';
import { describe } from '../server/describe.ts';
import { handOver } from '../server/hand-over.ts';
import { readNonce } from '../server/nonce.ts';
import { lookUp, sendRobotsAway } from '../server/public-api.ts';
import { webConfig } from '../server/settings.ts';
import { cardName, numberOf } from '../text/card-name.ts';
import { goToOnlyAddress, hasQuery, type Query } from './address.ts';
import { Shell } from './Shell.tsx';
import { Still, StillStyle } from './Still.tsx';

/** A short name in capitals is the same one. Nobody has to ask the API for anything else. */
function readHandle(asked: string): string {
  const handle = asked.toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(handle)) notFound();
  return handle;
}

const look = (handle: string) => lookUp('GET /v1/collections/{handle}', askFor(handle));

/** For generateMetadata(). The first picture is what somebody sees who gets the link in a chat. */
export async function describeCollection(asked: string): Promise<Metadata> {
  const handle = readHandle(asked);
  const found = await look(handle);
  if (found.state !== 'found') return {};
  const { owner, total, cards } = found.data;
  return describe({
    path: collectionHref(handle),
    title: collectionTitle(owner.displayName),
    description: 'Cards with their pictures, grades and serial numbers. They are shown, not sold.',
    picture: cards.flatMap(({ photos }) => photos)[0]?.large,
    isIndexed: total > 0,
  });
}

/** What somebody shows to everybody, for whoever comes with a link. */
export async function collectionPage(asked: string, query: Query): Promise<ReactNode> {
  const { settings } = webConfig();
  const handle = readHandle(asked);
  const found = await look(handle);
  if (found.state === 'gone') notFound();
  if (found.state === 'unknown') {
    await sendRobotsAway();
    return <App settings={settings} />;
  }
  goToOnlyAddress('/collections', asked, handle, query);
  if (hasQuery(query)) return <App settings={settings} />;
  const title = collectionTitle(found.data.owner.displayName);
  const page = handOver(collectionHref(handle), `${title} · ${settings.appName}`, [
    { route: 'GET /v1/collections/{handle}', input: askFor(handle), found },
  ]);
  const first = (
    <Cards
      appName={settings.appName}
      title={title}
      collection={found.data}
      nonce={await readNonce()}
    />
  );
  return <App settings={settings} first={first} page={page} />;
}

interface CardsProps {
  appName: string;
  title: string;
  collection: Collection;
  nonce: string | undefined;
}

const frontOf = ({ photos }: Collection['cards'][number]) =>
  photos.find(({ kind }) => kind === 'front');

/** As screens/collection/shown.tsx begins, for a stranger. */
function Cards({ appName, title, collection: { owner, total, cards }, nonce }: CardsProps) {
  return (
    <Shell
      appName={appName}
      title={title}
      tab="cards"
      back="/cards"
      icons={
        <span className="icon-button" aria-hidden="true">
          <Icon name="more" />
        </span>
      }
    >
      <div className="stack">
        <div className="line">
          <p className="muted">
            @{owner.handle} · {countText({ count: total, isMore: false })}
          </p>
          <span className="button quiet" aria-hidden="true">
            <Icon name="share" />
            <span>Share</span>
          </span>
        </div>
        {cards.length === 0 ? (
          <Empty text="No card is here right now." />
        ) : (
          <>
            <StillStyle
              nonce={nonce}
              cards={cards.map((card) => ({ photo: frontOf(card), number: numberOf(card) }))}
            />
            <ul className="grid">
              {cards.map((card) => {
                const { line1, line2, line3 } = cardName(card);
                const front = frontOf(card);
                return (
                  <li key={card.id} className="tile collected">
                    <a href={collectionHref(owner.handle, card.id)}>
                      <div className="photo">
                        <Still photo={front} number={numberOf(card)} />
                        {card.listingId !== null && <Badge kind="good">For sale</Badge>}
                      </div>
                      <div className="body">
                        <CardBadges of={card} />
                        <h2 className="name">{line1}</h2>
                        <p className="set">{line2}</p>
                        {line3 !== '' && <p className="kind">{line3}</p>}
                      </div>
                    </a>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Shell>
  );
}
