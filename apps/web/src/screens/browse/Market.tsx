'use client';
import './browse.css';

import { lazy, Suspense, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { type Asked, useList } from '../../api/use-answer.ts';
import { loadLater } from '../../later.ts';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { type Chip, Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { usePayments, useSide } from '../../person.tsx';
import { replace, useAddress } from '../../router.tsx';
import { cardName, gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { useAccountFirst, useWish } from './account-first.ts';
import { groupOf } from './bidding.ts';
import { addressWith, countText, type Filters, readFilters, TILES } from './filters.ts';
import { lookedAt } from './looked.ts';
import { ownBid, PlaceBid, useOwnBids } from './PlaceBid.tsx';
import { SoldPrices } from './SoldPrices.tsx';
import { FoundCards } from './Tiles.tsx';
import { useWanted, wantedText } from './wanted.ts';
import { WantSheet } from './WantSheet.tsx';

type Data = Answer<'GET /v1/cards/{cardId}/market'>;
type Group = Data['grades'][number];

// A page of its own, which nobody else has to load.
const SellerMarket = lazy(() => loadLater(() => import('../market/SellerMarket.tsx')));

interface MarketProps {
  by: Asked<Data>;
  /** As the address has it. The list of the copies is asked for at the same time as `by`. */
  product: { cardId: string } | { sealedProductId: string };
}

/** The page of a card or a box. Whoever sells sees what it is worth and what to do about it, everybody else the copies. */
export function Market({ by, product }: MarketProps) {
  const isSeller = useSide() === 'seller';
  const { data, error } = by;
  if (error?.status === 404 || error?.status === 400) {
    return (
      <Frame title="Copies" back="/cards">
        <NotHere text="Nobody shows this at the moment.">
          <Button kind="second" href="/cards">
            All cards
          </Button>
        </NotHere>
      </Frame>
    );
  }
  if (!isSeller) return <AllCopies by={by} />;
  const wait = (
    <Frame title={data ? cardName(data).line1 : 'Copies'} back="/cards">
      <Loading shapes="page" />
    </Frame>
  );
  return (
    <Suspense fallback={wait}>
      <SellerMarket by={by} product={product} />
    </Suspense>
  );
}

/** Every copy of one card or box: what is for sale and what was paid, and with payments on what others would pay. */
function AllCopies({ by }: { by: Asked<Data> }) {
  const { data } = by;
  const [isWanted, setWanted] = useState(false);
  const { query } = useAddress();
  const first = useAccountFirst();
  useWish(undefined, ({ what }) => setWanted(what === 'want'));
  return (
    <Frame
      title={data ? cardName(data).line1 : 'Copies'}
      back="/cards"
      bar={
        data?.card && (
          <Button kind="main" onTap={() => first(() => setWanted(true), { what: 'want' })}>
            Tell me when one is for sale
          </Button>
        )
      }
    >
      <Loaded by={by} shapes="page">
        {(market) => <Copies market={market} />}
      </Loaded>
      {data?.card && (
        <WantSheet
          card={data.card}
          like={lookedAt(query)}
          isOpen={isWanted}
          onClose={() => setWanted(false)}
        />
      )}
    </Frame>
  );
}

const nameOf = (slab: Group['slab']) => gradeText(slab) ?? 'Raw';

function Copies({ market }: { market: Data }) {
  const { card, sealedProduct, grades } = market;
  const payments = usePayments();
  const { path, query } = useAddress();
  const { grader, grade, raw } = readFilters(query);
  const copy: Filters = { grader, grade, raw };
  const isAll = Object.values(copy).every((value) => value === undefined);
  const chosen = raw
    ? groupOf(grades, null)
    : grader && groupOf(grades, { grader, grade: grade ?? null });
  /** Two grades never stand in one chart, so with all of them it is about the one with the most sales. */
  const [most, next] = grades.toSorted((a, b) => b.sales.count - a.sales.count);
  const charted = isAll ? most : chosen;
  const sold = charted?.sales.count ?? 0;
  const list = useList('GET /v1/listings', {
    query: { cardId: card?.id, sealedProductId: sealedProduct?.id, ...copy, limit: TILES },
  });
  const wanted = useWanted(card);
  /** It is counted for one grade. With all of them on the page it says which. */
  const wantedGrade = wanted && groupOf(grades, wanted.listing.slab);

  const chips: Chip[] = grades.map((group) => ({
    label: `${nameOf(group.slab)} (${group.asks.count})`,
    isOn: group === chosen,
    onTap: () => replace(addressWith(path, group.slab ?? { raw: 'true' })),
  }));
  const count = grades.reduce((sum, { asks }) => sum + asks.count, 0);
  const all: Chip = { label: `All (${count})`, isOn: isAll, onTap: () => replace(path) };
  const { line2, line3 } = cardName(market);
  return (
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
      {card && (grades.length > 1 || !isAll) && (
        <Chips label="Grade" isPlain chips={[all, ...chips]} />
      )}
      {/* What the web server has handed over has no bids, see hand-over.ts. They come with the answer to the app. */}
      {payments && market.bidsShownAt !== '' && (
        <Bids market={market} groups={chosen ? [chosen] : grades} />
      )}
      <Loaded by={list} shapes="tiles">
        {([page]) =>
          !page || page.total.count === 0 ? (
            <Empty text="Nobody has one for sale at the moment." />
          ) : (
            // The prices of today are no text for a search engine: it would show them for weeks.
            <section className="stack tight" data-nosnippet="">
              <p className="how-many" role="status">
                {/* Not "for sale": one that is "Coming soon" counts too. */}
                <b>{countText(page.total, ['copy', 'copies'])}</b>
                {chosen && chosen.asks.lowestCents !== null && (
                  <span className="muted"> from {money(chosen.asks.lowestCents)}</span>
                )}
              </p>
              {wanted && wantedGrade && (isAll || wantedGrade === chosen) && (
                <p>
                  {isAll && grades.length > 1 && `${nameOf(wantedGrade.slab)}: `}Wanted by{' '}
                  {wantedText(wanted)}
                </p>
              )}
              <FoundCards list={list} />
            </section>
          )
        }
      </Loaded>
      {card && (
        <SoldPrices
          cardId={card.id}
          copy={copy}
          chart={
            charted && {
              grade: charted.slab ?? { raw: 'true' },
              isMost: isAll && next ? sold > next.sales.count : undefined,
            }
          }
          wasSold={sold > 0}
        />
      )}
      {sealedProduct && sold > 0 && <SoldPrices boxId={sealedProduct.id} />}
      {payments && <Button href="/sold">What was sold lately</Button>}
    </div>
  );
}

/** What others would pay. A bid is for exactly one grade, and nobody can bid on a card without one. */
function Bids({ market, groups }: { market: Data; groups: readonly Group[] }) {
  const { card, sealedProduct, bidsShownAt } = market;
  const own = useOwnBids(true).data?.bids ?? [];
  const slabs = card ? groups.filter(({ slab }) => slab !== null) : groups;
  if (slabs.length === 0) return null;
  return (
    <section className="panel stack" data-nosnippet="">
      <h2>Bids</h2>
      {slabs.map(({ slab, bids, sales }) => {
        const about = card && slab ? { cardId: card.id, slab } : undefined;
        const box = sealedProduct?.upc ? { sealedProductId: sealedProduct.id } : undefined;
        const target = about ?? box;
        const mine = target && ownBid(own, target);
        const more = bids.count - bids.highest.length;
        return (
          <div key={nameOf(slab)} className="stack tight">
            {card && <h3>{nameOf(slab)}</h3>}
            {bids.count === 0 && <p className="muted">No bids yet.</p>}
            <dl className="facts">
              {bids.highest.map(({ amountCents, bidder }, index) => (
                // Nothing tells two people without a name apart.
                <div key={index}>
                  <dt>{bidder ? `${bidder.displayName} @${bidder.handle}` : 'Anonymous'}</dt>
                  <dd className="bid">{money(amountCents)}</dd>
                </div>
              ))}
            </dl>
            {more > 0 && <p className="muted">and {more} lower</p>}
            {/* The last sale stands in "Sold prices", which goes by day. By time it can be another one (D63). */}
            {sales.typical && (
              <p>
                Most sell for {money(sales.typical.lowCents)} to {money(sales.typical.highCents)}{' '}
                (from {sales.typical.sellers} sellers)
              </p>
            )}
            {mine && <p>Your bid: {money(mine.amountCents)}</p>}
            {target && <PlaceBid about={target} />}
          </div>
        );
      })}
      <p className="hint">Bids as of {timeText(bidsShownAt)}. New ones show later.</p>
    </section>
  );
}
