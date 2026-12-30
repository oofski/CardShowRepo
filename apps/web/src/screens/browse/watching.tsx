'use client';
import './browse.css';

import { Fragment } from 'react';

import type { Answer } from '../../api/call.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { CardTile } from '../../parts/CardTile.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useAddress } from '../../router.tsx';
import { showDays } from '../../text/times.ts';
import { PartOfWatching } from '../collection/PartOfWatching.tsx';
import { Wants } from './Wants.tsx';

type Page = Answer<'GET /v1/follows'>;

const TABS = [
  { tab: 'cards', label: 'Cards' },
  { tab: 'wants', label: 'Want list' },
  { tab: 'sellers', label: 'Sellers' },
  { tab: 'shows', label: 'Shows' },
] as const;

/** What this person has marked with a heart, and what they look for. */
export default function Watching() {
  const { path, query } = useAddress();
  const tab = TABS.find((one) => one.tab === query.get('tab'))?.tab ?? 'cards';
  return (
    <Frame
      title="Watching"
      under={
        <>
          <PartOfWatching here="/watching" />
          <Chips
            label="What you watch"
            isPlain
            chips={TABS.map((one) => ({
              label: one.label,
              href: `${path}?tab=${one.tab}`,
              isOn: one.tab === tab,
            }))}
          />
        </>
      }
    >
      {tab === 'wants' ? <Wants /> : <Followed key={tab} tab={tab} />}
    </Frame>
  );
}

/** Only hearts from after these words went online count (D76, `watchers.since`). */
const WHO_WATCHES = 'Everybody sees how many people watch a card, never who.';

const WHAT = { cards: 'items', sellers: 'sellers', shows: 'shows' } as const;
const EMPTY = {
  cards: 'Tap the heart of a card, and it is here. We tell you when it gets cheaper.',
  sellers: 'Follow a seller, and we tell you about new cards.',
  shows: 'Follow a show, and we tell you when it has a new day or is cancelled.',
};

function Followed({ tab }: { tab: keyof typeof WHAT }) {
  const list = useList('GET /v1/follows', { query: { what: WHAT[tab] } });
  return (
    <Loaded by={list} shapes={tab === 'cards' ? 'tiles' : 'rows'}>
      {(pages) => {
        const follows = pages.flatMap((page) => page.follows);
        const words = tab === 'cards' && <p className="muted">{WHO_WATCHES}</p>;
        if (follows.length === 0) {
          return (
            <div className="stack">
              {words}
              <Empty text={EMPTY[tab]} />
            </div>
          );
        }
        return (
          <div className="stack">
            {words}
            {tab === 'cards' ? <Cards follows={follows} /> : <Rows follows={follows} />}
            <More list={list} />
          </div>
        );
      }}
    </Loaded>
  );
}

function Cards({ follows }: { follows: Page['follows'] }) {
  const gone = follows.filter(({ listing }) => listing === null);
  return (
    <>
      <ul className="grid">
        {follows.map(({ id, listing }) => listing && <CardTile key={id} listing={listing} />)}
      </ul>
      {gone.length > 0 && (
        <ul className="rows">
          {gone.map(({ id, itemTitle }) => (
            <CardRow key={id} item={itemTitle ?? 'Card'} end={<Forget followId={id} />}>
              <span className="muted">Not for sale at the moment</span>
            </CardRow>
          ))}
        </ul>
      )}
    </>
  );
}

/** A card that is gone says nothing about itself any more, so there is no heart for it. */
function Forget({ followId }: { followId: string }) {
  const unfollow = useSend('DELETE /v1/follows/{followId}', {
    refresh: ['GET /v1/follows', 'GET /v1/follows/ids'],
  });
  return (
    <>
      <Button
        isBusy={unfollow.isSending}
        onTap={() => unfollow.send({ path: { followId } })}
        needsConnection
      >
        Take it off
      </Button>
      {unfollow.error?.code !== 'not_found' && <Refused by={unfollow} />}
    </>
  );
}

function Rows({ follows }: { follows: Page['follows'] }) {
  return (
    <ul className="rows">
      {follows.map(({ id, seller, show }) => (
        <Fragment key={id}>
          {seller && (
            <CardRow
              item={seller.displayName}
              href={`/sellers/${seller.handle}`}
              end={
                <Heart target={{ sellerHandle: seller.handle }} name={seller.displayName} isInTop />
              }
            >
              <span className="muted">@{seller.handle}</span>
            </CardRow>
          )}
          {show && (
            <CardRow
              item={show.name}
              href={`/shows/${show.id}`}
              end={<Heart target={{ showId: show.id }} name={show.name} isInTop />}
            >
              <span className="muted">
                {show.city}, {show.region} · {showDays(show.days)}
              </span>
              {show.isCancelled && <span>Cancelled</span>}
              {show.isOver && <span>Over</span>}
            </CardRow>
          )}
        </Fragment>
      ))}
    </ul>
  );
}
