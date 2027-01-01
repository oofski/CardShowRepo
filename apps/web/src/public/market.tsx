import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import type { Answer } from '../api/call.ts';
import { App } from '../app.tsx';
import { stepFor } from '../auth/steps.ts';
import { Badge } from '../parts/Badge.tsx';
import { Empty } from '../parts/Empty.tsx';
import { countText, TILES } from '../screens/browse/filters.ts';
import { describe, type Description } from '../server/describe.ts';
import { handOver } from '../server/hand-over.ts';
import { readNonce } from '../server/nonce.ts';
import { lookUp, presentSettings, sendRobotsAway } from '../server/public-api.ts';
import { webConfig } from '../server/settings.ts';
import { cardName, gradeText } from '../text/card-name.ts';
import { goToOnlyAddress, hasQuery, isId, type Query } from './address.ts';
import { MainLink, Shell } from './Shell.tsx';
import { Tiles } from './Tiles.tsx';

type Market = Answer<'GET /v1/cards/{cardId}/market'>;
type Listings = Answer<'GET /v1/listings'>;
/** The first part of the address. */
type Folder = 'cards' | 'boxes';

const lookUpMarket = (folder: Folder, id: string) =>
  folder === 'cards'
    ? lookUp('GET /v1/cards/{cardId}/market', { path: { cardId: id } })
    : lookUp('GET /v1/boxes/{boxId}/market', { path: { boxId: id } });

/** The same question as in screens/browse/Market.tsx. */
const copiesOf = (folder: Folder, id: string) => ({
  query: { ...(folder === 'cards' ? { cardId: id } : { sealedProductId: id }), limit: TILES },
});

function look(folder: Folder, id: string) {
  if (!isId(id)) notFound();
  return Promise.all([lookUpMarket(folder, id), lookUp('GET /v1/listings', copiesOf(folder, id))]);
}

const idOf = ({ card, sealedProduct }: Market): string => (card ?? sealedProduct)?.id ?? '';

function descriptionOf(folder: Folder, market: Market, list?: Listings): Description {
  const { spoken } = cardName(market);
  return {
    path: `/${folder}/${idOf(market)}`,
    title: spoken,
    description:
      folder === 'cards'
        ? `Copies of ${spoken} that sellers have now, with photos, grades and where to find them.`
        : `Sealed: ${spoken}. Copies that sellers have now, with photos and where to find them.`,
    picture: list?.listings.find(({ photo }) => photo !== null)?.photo?.large,
    isIndexed: market.grades.some(({ asks, sales }) => asks.count > 0 || sales.count > 0),
  };
}

/** For generateMetadata() of a card or a box. */
export async function describeMarket(folder: Folder, id: string): Promise<Metadata> {
  const [market, list] = await look(folder, id);
  if (market.state !== 'found') return {};
  const listings = list.state === 'found' ? list.data : undefined;
  return describe(descriptionOf(folder, market.data, listings));
}

/** Every copy of a card or a box, for whoever comes from outside: a person with a link, a chat or a search engine. */
export async function marketPage(folder: Folder, id: string, query: Query): Promise<ReactNode> {
  const { settings } = webConfig();
  const [[market, list], present] = await Promise.all([look(folder, id), presentSettings()]);
  if (market.state === 'gone') notFound();
  if (market.state === 'unknown') {
    await sendRobotsAway();
    return <App settings={settings} />;
  }
  const { data } = market;
  goToOnlyAddress(`/${folder}`, id, idOf(data), query);
  if (hasQuery(query)) return <App settings={settings} />;

  const payments = present?.onlinePayments;
  const { path, title } = descriptionOf(folder, data);
  const page = handOver(path, `${title} · ${settings.appName}`, [
    {
      ...(folder === 'cards'
        ? { route: 'GET /v1/cards/{cardId}/market', input: { path: { cardId: id } } }
        : { route: 'GET /v1/boxes/{boxId}/market', input: { path: { boxId: id } } }),
      found: market,
      // It has no bids, and with payments on the app shows them.
      isOld: payments !== false,
    },
    { route: 'GET /v1/listings', input: copiesOf(folder, id), found: list },
  ]);
  const copies = list.state === 'found' ? list.data : undefined;
  const first = (
    <Copies
      appName={settings.appName}
      market={data}
      list={copies}
      path={path}
      payments={payments ?? false}
      now={Date.now()}
      nonce={await readNonce()}
    />
  );
  return <App settings={settings} first={first} page={page} />;
}

interface CopiesProps {
  appName: string;
  market: Market;
  list: Listings | undefined;
  path: string;
  payments: boolean;
  now: number;
  nonce: string | undefined;
}

/** As screens/browse/Market.tsx begins, for a stranger who has chosen nothing. */
function Copies({ appName, market, list, path, payments, now, nonce }: CopiesProps) {
  const { card, grades } = market;
  const { line1, line2, line3 } = cardName(market);
  const count = grades.reduce((sum, { asks }) => sum + asks.count, 0);
  return (
    <Shell
      appName={appName}
      title={line1}
      tab="cards"
      back="/cards"
      bar={
        card && <MainLink href={stepFor('/sign-in', path)}>Tell me when one is for sale</MainLink>
      }
    >
      <div className="stack">
        <section>
          {(card?.isRookie || card?.isAutograph) && (
            <div className="badges">
              {card.isRookie && <Badge>RC</Badge>}
              {card.isAutograph && <Badge>Auto</Badge>}
            </div>
          )}
          <p className="muted">{[line2, line3].filter(Boolean).join(' · ')}</p>
        </section>
        {card && grades.length > 1 && (
          // On a phone the row moves sideways, and a keyboard has to reach it.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1, nothing in it takes the focus
          <div className="chips plain" role="group" aria-label="Grade" tabIndex={0}>
            <span className="chip" aria-current="page">
              {`All (${count})`}
            </span>
            {grades.map(({ slab, asks }) => {
              const name = gradeText(slab) ?? 'Raw';
              return (
                <span key={name} className="chip">
                  {`${name} (${asks.count})`}
                </span>
              );
            })}
          </div>
        )}
        {list?.total.count === 0 && <Empty text="Nobody has one for sale at the moment." />}
        {list !== undefined && list.total.count > 0 && (
          <section className="stack tight" data-nosnippet="">
            <p className="how-many">
              <b>{countText(list.total, ['copy', 'copies'])}</b>
            </p>
            <Tiles listings={list.listings} now={now} payments={payments} nonce={nonce} />
          </section>
        )}
      </div>
    </Shell>
  );
}
