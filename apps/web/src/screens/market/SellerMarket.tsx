'use client';
import './market.css';

import { lazy, Suspense, useEffect, useMemo, useState } from 'react';

import { now } from '../../api/clock.ts';
import { type Asked, type AskedList, useList } from '../../api/use-answer.ts';
import { loadLater } from '../../later.ts';
import { type Item, useCopy } from '../../offline/copy.ts';
import { choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Frame, fromWidth } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded, Loading, Old } from '../../parts/Loaded.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useMe, usePayments, useShop } from '../../person.tsx';
import { back, Link, place, replace, useAddress } from '../../router.tsx';
import { cardLine, cardName, gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { soldDay } from '../../text/times.ts';
import { useWish } from '../browse/account-first.ts';
import { groupOf } from '../browse/bidding.ts';
import { addressWith } from '../browse/filters.ts';
import { lookedAt } from '../browse/looked.ts';
import { useWanted, wantedText } from '../browse/wanted.ts';
import { WantSheet } from '../browse/WantSheet.tsx';
import { useSellToBid } from '../deals/sell-to-bid.ts';
import { type Offers, useOffers } from '../deals/shop-offers.ts';
import { WriteSheet } from '../deals/WriteSheet.tsx';
import { BuyFrom, Elsewhere, SellTo } from './Book.tsx';
import { Does, Missing } from './Does.tsx';
import { type Fact, Facts } from './Facts.tsx';
import { PriceSheet } from './PriceSheet.tsx';
import {
  asksOf,
  countSince,
  factsOfAsks,
  figuresOf,
  firstGrade,
  type Group,
  holderOf,
  holdsBy,
  type InGrade,
  isLong,
  isSameSlab,
  isToBuy,
  type Listing,
  lowestOfOthers,
  type Market,
  type Mine,
  mineOf,
  moveText,
  othersFor,
  type Slab,
  slabName,
  stockOf,
  waitingOf,
  withAsks,
} from './rules.ts';
import { type History, type Product, type Range, useSales } from './use-sales.ts';
import { useWaiting } from './use-waiting.ts';

// Only where something was sold online.
const SoldWay = lazy(() => loadLater(() => import('./SoldWay.tsx')));

/** The menu of a computer is there from here on. */
const useIsWide = fromWidth(900);
/** All copies of nearly every card, in all grades. So another grade asks for nothing. */
const COPIES = 100;
/** So many of the last sales at first. */
const TRADES = 8;
/** So long the page waits to hear for which of several own grades an offer is. */
const GRADE_MS = 1_500;
/**
 * The copies stand beside the prices of the market, so they are loaded again as often. And also while the page stays open:
 * nothing else says that a colleague has sold one at the booth.
 */
const LIVE = { isFresh: true, every: 120_000 };

type Copies = AskedList<{ listings: Listing[]; next: string | null }>;
interface SellerMarketProps {
  by: Asked<Market>;
  product: Product;
}

/** One card in one grade, for somebody who sells: what it is worth, who wants it, who else has it, and what to do now. */
export default function SellerMarket({ by, product }: SellerMarketProps) {
  const isWide = useIsWide();
  const payments = usePayments();
  const { query } = useAddress();
  const shop = useShop();
  const copy = useCopy();
  const list: Copies = useList(
    'GET /v1/listings',
    { query: { ...product, sort: 'price_low', limit: COPIES } },
    LIVE,
  );
  const { data, error } = by;
  const { items } = copy;
  const id = 'cardId' in product ? product.cardId : product.sealedProductId;
  // Before the card has its name, the id says enough to ask for the offers at the same time.
  const stock = useMemo(
    () =>
      data
        ? stockOf(items, data)
        : items.filter(({ card, sealedProduct }) => (card ?? sealedProduct)?.id === id),
    [items, data, id],
  );
  const handle = shop?.seller.handle;
  const own = useMemo<InGrade[]>(() => {
    const listings = list.data?.flatMap((page) => page.listings) ?? [];
    return [...listings.filter(({ seller }) => seller.handle === handle), ...stock];
  }, [list.data, stock, handle]);
  const offers = useOffers(own.length > 0 ? shop?.sellerId : undefined);

  const isListKnown = list.data !== undefined || list.error !== null;
  // What the web server has handed over has no bids, see hand-over.ts. They come at once.
  const hasBids = !payments || data === undefined || data.bidsShownAt !== '' || error !== null;
  // With several own grades the page begins with the one that somebody has made an offer for. It must not change to it later.
  const isLate = useIsLate(GRADE_MS);
  const [isBegun, setBegun] = useState(false);
  const isReady =
    isBegun ||
    isLate ||
    offers.isKnown ||
    lookedAt(query) !== undefined ||
    new Set(own.map(({ slab }) => gradeText(slab))).size < 2;
  const canBegin = isListKnown && hasBids && isReady;
  if (canBegin && data !== undefined && !isBegun) setBegun(true);
  return (
    <Frame
      title={data ? cardName(data).line1 : 'Card'}
      isTitleHidden={data !== undefined}
      {...(!isWide && { back: '/cards', icons: <LookUp /> })}
    >
      <Loaded by={by} shapes="page">
        {(market) =>
          canBegin ? (
            <>
              {list.isOld && !by.isOld && <Old by={list} />}
              <OneCard
                key={market.card?.id ?? market.sealedProduct?.id}
                market={market}
                product={product}
                list={list}
                stock={stock}
                own={own}
                offers={offers}
                isWide={isWide}
              />
            </>
          ) : (
            <Loading shapes="page" onAgain={list.reload} />
          )
        }
      </Loaded>
    </Frame>
  );
}

function useIsLate(ms: number): boolean {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return isLate;
}

const LookUp = () => (
  <Link className="market-link" href="/look-up">
    <Icon name="scan" />
    Look up a slab
  </Link>
);

interface OneCardProps {
  market: Market;
  product: Product;
  list: Copies;
  /** What the inventory on this phone has of it, see stockOf(). */
  stock: readonly Item[];
  /** The same with those that everybody sees, in all grades. */
  own: readonly InGrade[];
  offers: Offers;
  isWide: boolean;
}

/** What is open over the page. */
type Open = { what: 'price' | 'message'; itemId: string } | { what: 'want' };

function OneCard(props: OneCardProps) {
  const { product, list: all, own, offers, isWide } = props;
  const { card, sealedProduct } = props.market;
  const payments = usePayments();
  const about = { now: now(), payments };
  const { path, query } = useAddress();
  const shop = useShop();
  const shops = useMe()?.sellers.map(({ seller }) => seller.handle) ?? [];
  const copy = useCopy();
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  useWish(undefined, ({ what }) => {
    if (what === 'want') setOpen({ what });
  });

  // Two grades never mix, so the page is always about one of them.
  const [start] = useState(() =>
    firstGrade(props.market, own, payments, waitingOf(offers.all ?? [], own, about)[0]),
  );
  const looked = lookedAt(query);
  const slab: Slab =
    looked === 'raw' || card === null
      ? null
      : looked?.grade
        ? { grader: looked.grader, grade: looked.grade }
        : start;
  const toGrade = (one: Slab) => replace(addressWith(path, one ?? { raw: 'true' }));

  // Only a card with more copies than that asks for those of one grade.
  const ofGrade: Copies = useList(
    'GET /v1/listings',
    all.hasMore && card
      ? {
          query: {
            ...product,
            ...(slab ?? { raw: 'true' as const }),
            sort: 'price_low',
            limit: COPIES,
          },
        }
      : 'skip',
    LIVE,
  );
  const list = all.hasMore && card ? ofGrade : all;
  const isWhole = list.data !== undefined && !list.hasMore;
  const handle = shop?.seller.handle;
  const isHeld = holdsBy(offers.all, offers.at);
  const listings = (list.data ?? all.data ?? [])
    .flatMap((page) => page.listings)
    .map((one) =>
      one.seller.handle === handle
        ? { ...one, isOnHold: isHeld(one.id, one.isOnHold, list.loadedAt) }
        : one,
    );
  const stock = props.stock.map((item): Item => {
    const isOnHold = isHeld(item.id, item.saleState === 'reserved', copy.loadedAt);
    return { ...item, saleState: isOnHold ? 'reserved' : 'available' };
  });
  const market = withAsks(
    props.market,
    listings,
    (one) => isWhole && (list === all || isSameSlab(one, slab)),
  );
  const { grades } = market;
  const group = groupOf(grades, slab);
  const mine = mineOf({ listings, stock, slab, handle, isWhole }, about);
  const asks = asksOf(listings, slab, { ...about, own: shops, shop: handle });
  const isOnlyMine = asks.length > 0 && asks.every(({ isMine }) => isMine);

  // A new phone needs a while for the inventory. Only that knows of one that nobody else sees, and what tells two apart.
  const forSale = mine.filter(({ isForSale }) => isForSale);
  const isMineKnown =
    shop === undefined ||
    copy.loadedAt > 0 ||
    copy.error !== null ||
    (!all.hasMore && forSale.length === 1) ||
    (forSale.length > 0 && forSale.every(({ id }) => stock.some((item) => item.id === id)));
  const waiting = useWaiting({ offers, own, mine, slab, isBox: sealedProduct !== null });
  const { sell, accept, tapped } = useSellToBid();
  const highest = waiting.bids?.[0] ?? group?.bids.highest[0];
  const sales = useSoldHere(product, slab, payments ? group : undefined);
  const wanted = useWanted(card);
  const isWanted = wanted !== undefined && isSameSlab(wanted.listing.slab, slab);

  const alike = listings.filter((one) => isSameSlab(one.slab, slab));
  const figures = figuresOf({
    highBidCents: payments ? highest?.amountCents : undefined,
    lowAskCents: group?.asks.lowestCents ?? null,
    lastSale: sales.last,
    mine,
    toBuy: `${alike.filter(isToBuy).length}${isWhole ? '' : '+'}`,
    isOnlyMine,
  });
  const facts: Fact[] = [
    ...(isWanted ? [['Wanted by', wantedText(wanted)] as const] : []),
    ...watched(mine),
    ...(sales.isAny
      ? sales.facts
      : factsOfAsks(listings, slab, {
          figures,
          gradeCount: grades.length,
          isMore: all.hasMore,
          isOnlyMine,
        })),
  ];

  const changePrice = async (ids: readonly string[] = mine.map(({ id }) => id)) => {
    const free = mine.filter((one) => ids.includes(one.id) && one.isForSale && !one.isOnHold);
    const itemId =
      free.length > 1
        ? await choose({
            title: 'Which one?',
            options: free.map(({ id, name }) => ({ value: id, label: name })),
          })
        : (free[0]?.id ?? ids[0]); // of another shop of the same person
    if (itemId !== undefined) setOpen({ what: 'price', itemId });
  };
  const others = lowestOfOthers(asks);
  const words = [
    cardLine(market),
    card && slabName(slab).replaceAll(' ', '\u00a0'), // half of a grade says nothing
    card?.isRookie && 'RC',
    card?.isAutograph && 'Auto',
  ];
  // The large number says the price of the only one, and nobody needs a row for that.
  const isBuyFrom = asks.length > (isOnlyMine ? 1 : 0);
  /** To what holds an own card, or else to the card. */
  const holdOf = (ids: readonly string[]) => {
    const offer = holderOf(waiting.offers, ids);
    return offer ? `/deals/offers/${offer.id}` : `/inventory/${ids[0]}`;
  };
  return (
    <>
      <div className="market">
        {isWide && (
          <div className="market-back">
            <button type="button" className="market-link" onClick={() => back('/cards')}>
              <Icon name="back" />
              {place() > 0 ? 'Back' : 'All cards'}
            </button>
            <LookUp />
          </div>
        )}
        <Photo market={market} slab={slab} listings={alike} mine={mine} onBroken={list.reload} />
        <div className="market-name">
          <h2 className="page-name">{cardName(market).line1}</h2>
          <p className="muted">{words.filter(Boolean).join(', ')}</p>
        </div>
        {card && (grades.length > 1 || (grades.length === 1 && group === undefined)) && (
          <div className="market-grades">
            <Chips
              label="Grade"
              isPlain
              isWrapped
              chips={grades.map(({ slab: one, asks: { lowestCents } }) => ({
                label: slabName(one),
                detail: lowestCents === null ? undefined : money(lowestCents),
                isOn: isSameSlab(one, slab),
                onTap: () => toGrade(one),
              }))}
            />
          </div>
        )}
        {figures.length > 0 && (
          <dl className={isLong(figures) ? 'market-prices long' : 'market-prices'}>
            {figures.map(({ label, value, isBid }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={isBid ? 'up' : undefined}>{value || '\u00a0'}</dd>
              </div>
            ))}
          </dl>
        )}
        <Does
          market={market}
          slab={slab}
          mine={mine}
          own={own}
          waiting={waiting}
          onAgain={isMineKnown ? undefined : copy.reload}
          payments={payments}
          hasBids={highest !== undefined}
          isSelling={accept.isSending}
          onSell={(bid) => sell(bid, othersFor(bid, mine))}
          onPrice={() => changePrice()}
          onAlert={() => setOpen({ what: 'want' })}
          onGrade={toGrade}
        />
        {/* Of a tap on the button above, or on a row below. */}
        {tapped && accept.error && (
          <div className="market-refused">
            <Refused by={accept} />
          </div>
        )}
      </div>
      <div className="market-below">
        {sales.isAny && (
          <Suspense fallback={<div className="market-chart" />}>
            <SoldWay
              key={slabName(slab)}
              product={product}
              slab={slab}
              first={sales.range}
              move={
                isWanted && wanted.priceChangeBps !== undefined
                  ? moveText(wanted.priceChangeBps)
                  : undefined
              }
            />
          </Suspense>
        )}
        {sales.isAny && <Facts title="Key numbers" facts={facts} className="market-facts" />}
        {payments && (
          <SellTo
            group={group}
            bids={waiting.bids}
            bidCount={waiting.bidCount}
            onSell={(bid) => sell(bid, othersFor(bid, mine))}
          />
        )}
        {isBuyFrom && (
          <BuyFrom
            asks={asks}
            isOnlyMine={isOnlyMine}
            isMore={!isWhole}
            holdOf={holdOf}
            onMessage={(itemId) => setOpen({ what: 'message', itemId })}
            onPrice={changePrice}
          />
        )}
        {list.error && list.data === undefined && (
          <Missing text="Who else has one did not load." by={list} />
        )}
        {sales.trades && <Trades history={sales.trades} />}
        {card && <Elsewhere card={card} slab={slab} payments={payments} isSoldHere={sales.isAny} />}
        {!sales.isAny && <Facts title="Key numbers" facts={facts} />}
      </div>
      <PriceSheet
        itemId={open?.what === 'price' ? open.itemId : undefined}
        others={
          others === undefined ? undefined : `The lowest price of the others is ${money(others)}.`
        }
        offers={waiting.offers}
        onClose={close}
      />
      {open?.what === 'message' && <WriteSheet itemId={open.itemId} isOpen onClose={close} />}
      {card && (
        <WantSheet
          card={card}
          like={slab ?? 'raw'}
          isOpen={open?.what === 'want'}
          onClose={close}
        />
      )}
    </>
  );
}

/** So many people watch the own one. With several of them the numbers cannot be added: it can be the same people. */
function watched(mine: readonly Mine[]): Fact[] {
  const most = Math.max(0, ...mine.map(({ watchers = 0 }) => watchers));
  return most === 0 ? [] : [['Watching yours', most.toLocaleString('en-US')]];
}

/** Without the year, unless it is so long ago that somebody could take it for the coming one. */
const shortDay = (soldOn: string): string =>
  Date.parse(soldOn) > now() - 300 * 86_400_000
    ? soldDay(soldOn).replace(/,.*/, '')
    : soldDay(soldOn);

/** What it was sold for here, as far as the page needs it without the chart. */
function useSoldHere(product: Product, slab: Slab, group: Group | undefined) {
  const sales = group?.sales;
  const isAny = sales !== undefined && sales.count > 0;
  const lastOn = sales?.lastSoldOn ?? '';
  // Nobody has to look at an empty chart first.
  const isLately = Date.parse(lastOn) > now() - 89 * 86_400_000;
  const range: Range = isLately ? '90d' : '1y';
  const { data, error } = useSales(product, slab, isAny ? range : 'skip');
  const last = isAny
    ? {
        label: `Last sale, ${shortDay(data?.last?.soldOn ?? lastOn)}`,
        // The market has the last one by time, which can be another price of the same day (D63). So this one waits.
        value: data?.last ? money(data.last.totalCents) : error ? money(sales.lastCents ?? 0) : '',
      }
    : undefined;
  const facts: Fact[] = [];
  const count = (name: string, sold: number, more = '') => {
    if (sold > 0) facts.push([name, `${sold.toLocaleString('en-US')}${more}`]);
  };
  if (isAny && data) {
    const month = countSince(data.points, data.to);
    if (isLately) {
      // The history has 500 sales at most, and all of them can be of these days.
      count('Sales in 30 days', month, data.leftOut > 0 && month === data.points.length ? '+' : '');
      if (data.count > month) count('Sales in 90 days', data.count);
    }
    if (!isLately || sales.count > data.count) count('Sales in 1 year', sales.count);
  }
  if (sales?.typical) facts.push(['Typical price in 1 year', money(sales.typical.medianCents)]);
  return { isAny, range, last, facts, trades: isAny ? data : undefined };
}

/** The last sales one by one. There are never two prices for one line: a sale has no name and no time. */
function Trades({ history: { points, count, range } }: { history: History }) {
  const [isAll, setAll] = useState(false);
  const shown = isAll ? points : points.slice(0, TRADES);
  const facts = shown.map(({ soldOn, totalCents }): Fact => [soldDay(soldOn), money(totalCents)]);
  return (
    <Facts title="Recent trades" facts={facts} className="market-trades">
      {shown.length < points.length && (
        <Button onTap={() => setAll(true)}>
          See all {count.toLocaleString('en-US')}
          <span className="sr"> sales in {range === '1y' ? '1 year' : '90 days'}</span>
        </Button>
      )}
      {isAll && points.length < count && (
        <p className="market-rest">
          The newest {points.length.toLocaleString('en-US')} of {count.toLocaleString('en-US')}.
        </p>
      )}
    </Facts>
  );
}

interface PhotoProps {
  market: Market;
  slab: Slab;
  listings: readonly Listing[];
  mine: readonly Mine[];
  onBroken: () => void;
}

/** The own copy, or else the cheapest one with a photo. Never one of another grade: its label would say so. */
function Photo({ market, slab, listings, mine, onBroken }: PhotoProps) {
  const { card, sealedProduct } = market;
  const withPhoto = listings.filter(({ photo }) => photo !== null);
  const one = withPhoto.find(({ id }) => mine.some((own) => own.id === id)) ?? withPhoto[0];
  if (one?.photo) {
    const { spoken } = cardName({ ...market, slab });
    return (
      <Link className="market-card" href={`/items/${one.id}`}>
        <Picture src={one.photo.large} alt={spoken} onBroken={onBroken} />
      </Link>
    );
  }
  const number = card?.cardNumber ? `#${card.cardNumber}` : (card ?? sealedProduct)?.year;
  return (
    <div className="market-card">
      <p
        className="market-number"
        style={{ '--letters': number?.length ?? 4 } as React.CSSProperties}
      >
        {number}
      </p>
      <p className="muted">No photo yet</p>
    </div>
  );
}
