'use client';
import './browse.css';

import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { type AskedList, useList } from '../../api/use-answer.ts';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { useMe } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { monthText } from '../../text/times.ts';
import { collectionHref } from '../collection/words.ts';
import { useAccountFirst } from './account-first.ts';
import { isOn } from './card-state.ts';
import { countText, TILES } from './filters.ts';
import { Line, Menu, Share } from './Menu.tsx';
import { useIsOwn } from './own-shop.ts';
import { TableLink } from './Place.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { useAtShow } from './the-show.ts';
import { FoundCards } from './Tiles.tsx';

type Ratings = Answer<'GET /v1/sellers/{handle}/ratings'>;

/** A shop, by its handle. No route is only about a shop, so its name comes with its first card. */
export default function Seller({ id }: { id: string }) {
  const handle = id.toLowerCase();
  const list = useList('GET /v1/listings', { query: { seller: handle, limit: TILES } });
  const ratings = useList('GET /v1/sellers/{handle}/ratings', { path: { handle } });
  const [open, setOpen] = useState<'ratings' | { ratingId: string } | { handle: string }>();
  const isOwn = useIsOwn(handle);
  const listings = list.data?.[0]?.listings ?? [];
  const name = listings[0]?.seller.displayName ?? `@${handle}`;
  const booth = listings.find(({ booths }) => booths.length > 0)?.booths[0];
  useAtShow(booth && isOn(booth) ? booth.show.id : undefined);

  if (ratings.error?.status === 404 || ratings.error?.status === 400) {
    return (
      <Frame title="Seller" back="/cards">
        <NotHere text="There is no such shop.">
          <Button kind="second" href="/cards">
            All cards
          </Button>
        </NotHere>
      </Frame>
    );
  }
  const close = () => setOpen(undefined);
  return (
    <Frame
      title={name}
      back="/cards"
      icons={
        <>
          {!isOwn && <Heart target={{ sellerHandle: handle }} name={name} isInTop />}
          <SellerMenu
            handle={handle}
            name={name}
            isOwn={isOwn}
            onReport={() => setOpen({ handle })}
          />
        </>
      }
    >
      <div className="stack">
        <section className="panel stack">
          <div className="line">
            <p className="muted">@{handle}</p>
            <Stars ratings={ratings} onTap={() => setOpen('ratings')} />
          </div>
          {booth && <TableLink booth={booth} />}
          {ratings.data?.[0]?.hasCollection && (
            <Link className="out" href={collectionHref(handle)}>
              See the collection of this seller
            </Link>
          )}
        </section>
        <Loaded by={list} shapes="tiles">
          {([page]) =>
            !page || page.total.count === 0 ? (
              isOwn ? (
                <Empty text="Nothing of yours is for sale right now.">
                  <Button kind="second" href="/inventory">
                    Open my inventory
                  </Button>
                </Empty>
              ) : (
                <Empty text="Nothing for sale right now. Follow this seller, and we tell you." />
              )
            ) : (
              <div className="stack tight">
                <div className="line">
                  <p className="how-many" role="status">
                    <b>{countText(page.total)}</b>
                  </p>
                  <Button icon="search" href={`/cards?seller=${handle}`}>
                    Search them
                  </Button>
                </div>
                <FoundCards list={list} />
              </div>
            )
          }
        </Loaded>
      </div>
      <Sheet title="Ratings" isOpen={open === 'ratings'} onClose={close}>
        <RatingList ratings={ratings} onReport={(ratingId) => setOpen({ ratingId })} />
      </Sheet>
      {typeof open === 'object' && <ReportSheet about={open} isOpen onClose={close} />}
    </Frame>
  );
}

interface SellerMenuProps {
  handle: string;
  name: string;
  isOwn: boolean;
  onReport: () => void;
}

function SellerMenu({ handle, name, isOwn, onReport }: SellerMenuProps) {
  const isAdmin = useMe()?.isAdmin ?? false;
  const first = useAccountFirst();
  return (
    <Menu>
      <Share name={name} />
      {!isOwn && (
        <Line icon="flag" onTap={() => first(onReport)}>
          Report
        </Line>
      )}
      {isAdmin && (
        <Line icon="lock" href={`/admin/people/${handle}`}>
          Look at it as an admin
        </Line>
      )}
    </Menu>
  );
}

/** 4.8 (12 ratings). What buyers have written is behind it. */
function Stars({ ratings, onTap }: { ratings: AskedList<Ratings>; onTap: () => void }) {
  const first = ratings.data?.[0];
  if (first === undefined) return null;
  const { average, count } = first;
  if (average === null) return <p className="muted">No ratings yet</p>;
  return (
    <Button icon="star" onTap={onTap}>
      {average} ({count} {count === 1 ? 'rating' : 'ratings'})
    </Button>
  );
}

function RatingList({
  ratings,
  onReport,
}: {
  ratings: AskedList<Ratings>;
  onReport: (ratingId: string) => void;
}) {
  const first = useAccountFirst();
  return (
    <>
      <ul className="stack">
        {(ratings.data ?? [])
          .flatMap((page) => page.ratings)
          .map(({ id, stars, comment, month }) => (
            <li key={id} className="line at-top">
              <div>
                <p className="stars">
                  <Icon name="star" />
                  <b>{stars} of 5</b> <span className="muted">{monthText(month)}</span>
                </p>
                {comment !== null && <p className="as-typed">{comment}</p>}
              </div>
              <IconButton
                icon="flag"
                label={`Report the rating of ${monthText(month)}`}
                onTap={() => first(() => onReport(id))}
              />
            </li>
          ))}
      </ul>
      <More list={ratings} />
    </>
  );
}
