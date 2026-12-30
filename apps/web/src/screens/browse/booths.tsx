'use client';
import './browse.css';

import { useEffect, useState } from 'react';

import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { cameBack } from '../../router.tsx';
import { tableText } from '../../text/place.ts';
import { openText, showDays } from '../../text/times.ts';
import { countText } from './filters.ts';
import { fitsTable } from './find-table.ts';
import { ShowHead } from './ShowHead.tsx';
import { type Show, useAtShow, useShows, useTheShow } from './the-show.ts';
import { useReadNews } from './use-read-news.ts';

/** A show and who is there. Without an id it is the show where this phone is, or the next one. */
export default function Booths({ id }: { id: string }) {
  return id === '' ? <PresentShow /> : <OneShow id={id} />;
}

function PresentShow() {
  const { list, shows } = useShows();
  const { show: here } = useTheShow();
  return (
    <Frame title="Booths">
      <Loaded by={list}>
        {() => {
          const next = shows.find(({ isCancelled }) => !isCancelled) ?? shows[0];
          const show = here ?? shows.find(({ isOn }) => isOn) ?? next;
          if (show === undefined) return <Empty text="No show is planned yet." />;
          return (
            <div className="stack">
              <div className="line">
                <h2 className="page-name">{show.name}</h2>
                <Heart target={{ showId: show.id }} name={show.name} isInTop />
              </div>
              <ShowPage show={show} />
              <OtherShows than={show.id} />
            </div>
          );
        }}
      </Loaded>
    </Frame>
  );
}

function OneShow({ id }: { id: string }) {
  const listed = useShows().shows.find((show) => show.id === id);
  // Those that are over are not in the list. Nor does one show wait for a list of all.
  const one = useAnswer('GET /v1/shows/{showId}', listed ? 'skip' : { path: { showId: id } });
  const show = listed ?? one.data;
  useReadNews(id);
  useAtShow(show?.isOn ? id : undefined);
  if (one.error?.status === 404 || one.error?.status === 400) {
    return (
      <Frame title="Show" back="/shows">
        <NotHere text="We do not find this show.">
          <Button kind="second" href="/shows">
            All shows
          </Button>
        </NotHere>
      </Frame>
    );
  }
  return (
    <Frame
      title={show?.name ?? 'Show'}
      back="/shows"
      icons={show && <Heart target={{ showId: id }} name={show.name} isInTop />}
    >
      {show ? (
        <div className="stack">
          <ShowPage show={show} />
          <OtherShows than={id} />
        </div>
      ) : (
        <Loaded by={one}>{() => null}</Loaded>
      )}
    </Frame>
  );
}

function ShowPage({ show }: { show: Show }) {
  const isClosed = show.isOver || show.isCancelled;
  return (
    <>
      <section className="panel stack">
        <ShowHead show={show} />
        {!isClosed && (
          <Button kind="main" href={`/cards?showId=${show.id}`}>
            Open its cards
          </Button>
        )}
      </section>
      {!isClosed && <Tables key={show.id} show={show} />}
    </>
  );
}

/** What was typed last to find a table, by show. For whoever comes back from one table to look at the next. */
const typed = new Map<string, string>();

function Tables({ show }: { show: Show }) {
  const booths = useAnswer('GET /v1/shows/{showId}/booths', { path: { showId: show.id } });
  const [first] = useState(() => (cameBack() && typed.get(show.id)) || '');
  const [text, setText] = useState(first);
  useEffect(() => {
    typed.set(show.id, text);
  }, [show.id, text]);
  const count = booths.data?.booths.length ?? show.boothCount;
  return (
    // Who stands where is no text for a search engine.
    <section className="stack tight booths" data-nosnippet="">
      <h2>Sellers who use this app</h2>
      {count > 0 && (
        <p className="muted">{countText({ count, isMore: false }, ['booth', 'booths'])}</p>
      )}
      {/* The show has said so already, and nobody has to wait for an empty list. */}
      {count === 0 && booths.error === null ? (
        <Empty text="No seller has added a booth yet." />
      ) : (
        <Loaded by={booths}>
          {({ booths: all }) => {
            const found = all.filter((booth) => fitsTable(booth, text));
            return (
              <>
                <SearchField
                  label="Find a booth or seller"
                  placeholder="Find a booth or seller"
                  value={first}
                  onText={setText}
                  onSearch={setText}
                />
                {found.length === 0 ? (
                  <p role="status">No booth fits.</p>
                ) : (
                  <ul className="rows">
                    {found.map(({ id, tableNumber, seller, itemCount }) => (
                      <CardRow
                        key={id}
                        item={tableNumber === null ? 'Booth not known yet' : tableText(tableNumber)}
                        href={`/booths/${id}`}
                      >
                        <span>{seller.displayName}</span>
                        <span className="muted">
                          @{seller.handle} · {countText({ count: itemCount, isMore: false })}
                        </span>
                      </CardRow>
                    ))}
                  </ul>
                )}
              </>
            );
          }}
        </Loaded>
      )}
    </section>
  );
}

function OtherShows({ than }: { than: string }) {
  const { list, shows } = useShows();
  const others = shows.filter(({ id }) => id !== than);
  if (others.length === 0 && !list.hasMore) return null;
  return (
    <section className="stack tight">
      <h2>Other shows</h2>
      <ul className="rows">
        {others.map((show) => (
          <CardRow key={show.id} item={show.name} href={`/shows/${show.id}`}>
            <span className="muted">
              {show.city}, {show.region} · {showDays(show.days)}
            </span>
            <span>{show.isCancelled ? 'Cancelled' : show.isOn && openText(show, now())}</span>
          </CardRow>
        ))}
      </ul>
      <More list={list} />
    </section>
  );
}
