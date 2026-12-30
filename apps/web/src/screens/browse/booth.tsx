'use client';
import './browse.css';

import { useAnswer, useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { Link } from '../../router.tsx';
import { tableText } from '../../text/place.ts';
import { countText, TILES } from './filters.ts';
import { NOT_CONFIRMED } from './Place.tsx';
import { useIsOwn } from './own-shop.ts';
import { ShowHead } from './ShowHead.tsx';
import { useAtShow } from './the-show.ts';
import { FoundCards } from './Tiles.tsx';

/**
 * One table and what lies on it. For many this is the first page that they see, from a code on the table, so it says
 * where they are, whose cards these are, and what they can do.
 */
export default function Booth({ id }: { id: string }) {
  const booth = useAnswer('GET /v1/booths/{boothId}', { path: { boothId: id } });
  const { data, error } = booth;
  const isOwn = useIsOwn(data?.seller.handle);
  useAtShow(data?.show.isOn ? data.show.id : undefined);
  if (error?.status === 404 || error?.status === 400) {
    return (
      <Frame title="Booth" back="/shows">
        <NotHere text="This booth is not here any more. The show can be over, or the seller has left.">
          <Button kind="main" href="/shows">
            All booths
          </Button>
          <Button kind="second" href="/cards">
            All cards
          </Button>
        </NotHere>
      </Frame>
    );
  }
  const { tableNumber = null } = data ?? {};
  return (
    <Frame
      title={tableNumber === null ? 'Booth' : tableText(tableNumber)}
      back="/shows"
      icons={
        data &&
        !isOwn && (
          <Heart
            target={{ sellerHandle: data.seller.handle }}
            name={data.seller.displayName}
            isInTop
          />
        )
      }
    >
      <Loaded by={booth} shapes="page">
        {({ seller, show, isConfirmed }) => (
          <div className="stack">
            <section className="panel stack">
              <PersonLine person={seller} href={`/sellers/${seller.handle}`}>
                <Button href={`/sellers/${seller.handle}`}>See all cards</Button>
              </PersonLine>
              {tableNumber === null && <p>The number of the booth is not known yet.</p>}
              {!isConfirmed && <p className="muted">{NOT_CONFIRMED}</p>}
              <h2>
                <Link className="out" href={`/shows/${show.id}`}>
                  {show.name}
                </Link>
              </h2>
              <ShowHead show={show} />
            </section>
            <Cards id={id} />
          </div>
        )}
      </Loaded>
    </Frame>
  );
}

function Cards({ id }: { id: string }) {
  const list = useList('GET /v1/listings', { query: { boothId: id, limit: TILES } });
  return (
    <Loaded by={list} shapes="tiles">
      {([page]) =>
        !page || page.total.count === 0 ? (
          <Empty text="No cards are at this booth yet." />
        ) : (
          <div className="stack tight">
            <div className="line">
              <p className="how-many" role="status">
                <b>{countText(page.total)}</b> <span className="muted">at this booth</span>
              </p>
              <Button icon="search" href={`/cards?boothId=${id}`}>
                Search them
              </Button>
            </div>
            <p className="muted">Tap a card to see its photos, make an offer or ask the seller.</p>
            <FoundCards list={list} />
          </div>
        )
      }
    </Loaded>
  );
}
