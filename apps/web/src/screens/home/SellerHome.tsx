'use client';
import './seller-home.css';

import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import type { Offer } from '../../api/schema.ts';
import { later } from '../../later.ts';
import { useCopy } from '../../offline/copy.ts';
import { useReading, useWaiting } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { findFocus, useIsWide } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { type Shop, usePayments, useSettings } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { useChosenShow } from '../browse/the-show.ts';
import type { CardLook } from '../deals/CardLine.tsx';
import { useNews, useOffers } from '../deals/shop-offers.ts';
import { NewTerms } from '../people/Legal.tsx';
import { phoneZone } from '../shop/days.ts';
import type { Sellable } from '../stock/SoldForm.tsx';
import { type Line, linesOf } from '../stock/stock.ts';
import { Offers } from './Offers.tsx';
import { AddMore, OwnCards, StockFacts } from './OwnCards.tsx';
import { isSettled, Problems } from './Problems.tsx';
import {
  boothsOf,
  holdOn,
  onPhone,
  quietText,
  readDays,
  stockOfShop,
  toAnswer,
} from './shop-day.ts';
import { NoTitle } from './Title.tsx';
import { Today } from './Today.tsx';
import { useHasColumns } from './Waits.tsx';
import { Week } from './Week.tsx';

const useSheets = later(() => import('../deals/answer-parts.ts'));
const useSellParts = later(() => import('../stock/sell-parts.ts'));
const usePriceSheet = later(() => import('../market/PriceSheet.tsx'));
/** Below what one sees first, with the rules of the page of a card. */
const useWantedPart = later(() => import('./WantedHere.tsx'));

/** A colleague can sell one at any moment, and nothing else tells this phone. */
const LOOK_EVERY_MS = 60_000;
const GOOD_FOR_MS = 15_000;
/** So long the offers wait for the money that stands above them. Then nothing moves under a finger. */
const PATIENCE_MS = 1_500;
/** With fewer cards for sale the page says how more come in. */
const FEW = 5;
const NONE: readonly Offer[] = [];

type Open =
  | { what: 'yes' | 'counter'; offer: Offer; card: CardLook }
  | { what: 'find' }
  | { what: 'sold'; sold: Sellable }
  | { what: 'price'; itemId: string };

/**
 * Where a seller begins: the booth and the money of today, what waits for an answer, what people want of what they have, and
 * the week. The cards and the booth are on this phone, so they are there without a connection, and "Sold at booth" works.
 */
export default function SellerHome({ shop }: { shop: Shop }) {
  const { sellerId } = shop;
  const payments = usePayments();
  const plan = useSettings()?.plans.find((one) => one.plan === shop.plan);
  // Before payments nobody can get a larger plan, and then a button would lead to nothing.
  const hasProfit = shop.role === 'owner' && (payments || plan?.profitReport === true);
  const about = { now: now(), payments };
  const isWide = useIsWide();
  const hasColumns = useHasColumns();

  // What one sees first is asked first: the money and the offers. The cards are on the phone, or on their way to it.
  const sold = useAnswer(
    'GET /v1/seller/sold-lately',
    { query: { sellerId, timeZone: phoneZone() } },
    { every: LOOK_EVERY_MS, goodFor: GOOD_FOR_MS },
  );
  const offers = useOffers(sellerId);
  const copy = useCopy();
  const waiting = useWaiting();
  const reading = useReading();
  const [chosen] = useChosenShow();
  const all = offers.all ?? NONE;
  useNews(all, copy.items);

  const { items, holds } = copy;
  const minute = Math.floor(about.now / 60_000) * 60_000; // a hold can end while the page is open
  const lines = useMemo(
    // Before the phone has said what is sold, a card would be for sale for a moment.
    () => (reading === 'not yet' ? [] : linesOf({ items, holds }, waiting, sellerId, minute)),
    [items, holds, waiting, reading, sellerId, minute],
  );
  const stock = useMemo(() => stockOfShop(lines), [lines]);
  const isStockKnown = reading !== 'not yet' && (copy.loadedAt > 0 || lines.length > 0);
  const booths = boothsOf(copy.tables, chosen, about.now);
  const hasBooth = booths.booth !== undefined || booths.several.length > 0;

  const days = sold.data && readDays(sold.data, about.now);
  // After midnight the money on the page is that of yesterday.
  const isPast = days !== undefined && days.today === undefined;
  const askForToday = useEffectEvent(sold.reload);
  useEffect(() => {
    if (isPast) askForToday();
  }, [isPast]);

  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  const isTopThere = isSettled(sold) || isLate;
  const isKnown = isTopThere && offers.isKnown;
  const toDo = isKnown ? toAnswer(all, about) : [];
  const wantedPart = useWantedPart(isKnown && isStockKnown);
  /** Whether this shop has something that people want. Undefined while the page does not know it. */
  const [hasWanted, setHasWanted] = useState<boolean>();

  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const isAnswering = open?.what === 'yes' || open?.what === 'counter';
  const isSelling = open?.what === 'find' || open?.what === 'sold';
  const sheets = useSheets(isAnswering);
  const selling = useSellParts(isSelling);
  const price = usePriceSheet(open?.what === 'price');
  /** As it is by now. One that is not in the list any more has ended, or somebody has answered it. */
  const latest = isAnswering ? all.find(({ id }) => id === open.offer.id) : undefined;
  const isOver = latest === undefined || !toAnswer([latest], about).includes(latest);

  useLayoutEffect(findFocus); // the title is another one with each part that comes

  const isWaiting = toDo.length > 0;
  const { forSale, hidden } = stock;
  const isFew = isKnown && isStockKnown && !isWaiting && forSale.length < FEW;
  /** With no card at all the way to one is what the page is about. */
  const isBare = isFew && forSale.length + hidden === 0;
  // The sum does not know a sale of this phone yet, for a moment or until there is a connection.
  const hasSold =
    (days?.count ?? 0) > 0 ||
    waiting.some((one) => one.kind === 'sale' && one.sellerId === sellerId);
  /** Whether this is a new shop, or one that has sold all it had before this week. */
  const isAsked = isBare && !hasSold && days !== undefined;
  const before = useAnswer(
    'GET /v1/sales',
    isAsked ? { query: { as: 'seller', sellerId, limit: 1 } } : 'skip',
  );
  const bare = hasSold ? 'sold' : before.data?.sales.length === 0 ? 'new' : 'empty';
  const hasWide = isWaiting || (isKnown && isStockKnown && (!isAsked || isSettled(before)));
  /** Then nothing is more to the point, and otherwise the money of the last sales stands above it. */
  const isAddFirst = isBare && !hasSold;
  const does = isBare ? (
    <>
      <Button kind="main" href="/sell">
        Add a card
      </Button>
      <Button onTap={() => setOpen({ what: 'find' })}>Sold at booth</Button>
    </>
  ) : (
    <>
      <Button kind="main" onTap={() => setOpen({ what: 'find' })}>
        Sold at booth
      </Button>
      <Button href="/sell">Add a card</Button>
    </>
  );
  const holdOf = (line: Line) => holdOn(line, offers, copy, about.now);
  /** One card alone says itself who has it on hold. */
  const [only] = isWaiting || forSale.length !== 1 ? [] : forSale;
  const said = only && holdOf(only)?.id;
  const others = all.filter(({ id }) => id !== said);
  const quiet = isKnown ? quietText(others, about) : undefined;
  // On a computer its place goes by what stands beside it, and it does not move once it is there.
  const hasWeek =
    days !== undefined &&
    days.count > 0 &&
    (!hasColumns || hasWanted !== undefined || copy.error !== null);
  const week = hasWeek && <Week key="week" days={days} />;
  // One card says its price itself.
  const hasFacts = isKnown && isStockKnown && forSale.length > (isWaiting ? 0 : 1) && (
    <StockFacts stock={stock} isWhole={copy.isWhole} hasCount={isWaiting} />
  );
  const hasMore = hasWanted === true || (isFew && !isBare);
  let wide: ReactNode = null;
  if (isWaiting) {
    wide = (
      <Offers
        offers={toDo}
        items={items}
        onEnd={offers.by.reload}
        onOpen={(what, offer, card) => setOpen({ what, offer, card })}
      />
    );
  } else if (hasWide && isBare) wide = <AddMore bare={bare} />;
  else if (hasWide) {
    wide = (
      <OwnCards
        stock={stock}
        isWhole={copy.isWhole}
        booth={booths.booth}
        hasBooth={hasBooth}
        holdOf={holdOf}
        onEnd={offers.by.reload}
        onPrice={(itemId) => setOpen({ what: 'price', itemId })}
      />
    );
  } else if (!isKnown || copy.error === null) {
    wide = (
      <div className="desk-wide">
        <Loading shapes="page" />
      </div>
    );
  }
  return (
    <>
      {!hasWide && <NoTitle />}
      <NewTerms />
      <Problems all={[sold, offers.by, stockAsked(copy)]} />
      <WorkingFor />
      <div className="desk">
        {isAddFirst && wide}
        <div className="desk-side">
          <Today
            booths={booths}
            days={days}
            sold={sold}
            isBelowThere={hasWide}
            unsent={onPhone(waiting, sellerId)}
            hasProfit={hasProfit}
          >
            {isWide && <div className="desk-does">{does}</div>}
          </Today>
          {hasColumns && hasFacts}
          {hasColumns && !hasMore && week}
        </div>
        {!isAddFirst && wide}
        {quiet !== undefined && (
          <Link className="home-own desk-wide desk-quiet" href="/deals">
            <span>{quiet}</span>
            <Icon name="forward" />
          </Link>
        )}
        {isKnown && isStockKnown && wantedPart && (
          <wantedPart.WantedHere
            forSale={forSale}
            items={items}
            offers={all}
            sellerId={sellerId}
            onKnown={setHasWanted}
            onOffer={(offer, card) => setOpen({ what: 'yes', offer, card })}
          />
        )}
        {isFew && !isBare && <AddMore />}
        {(!hasColumns || hasMore) && week}
        {!hasColumns && hasFacts}
      </div>
      {!isWide && <div className="desk-thumb">{does}</div>}

      {isAnswering && sheets && (
        <>
          <sheets.YesSheet
            offer={open.what === 'yes' ? open.offer : undefined}
            isOver={isOver}
            card={open.card}
            onCounter={() => setOpen({ ...open, what: 'counter' })}
            onClose={close}
          />
          <sheets.CounterSheet
            offer={latest ?? { ...open.offer, isYourTurn: false }}
            priceCents={open.offer.askingPriceCents}
            isOpen={open.what === 'counter'}
            onClose={close}
          />
        </>
      )}
      {isSelling && selling && (
        <>
          <selling.FindSheet
            lines={lines}
            holds={holds}
            isWhole={copy.isWhole}
            isKnown={isStockKnown}
            isOpen={open.what === 'find'}
            onFound={(found) => setOpen({ what: 'sold', sold: found })}
            onClose={close}
          />
          {open.what === 'sold' && <selling.SoldSheet sold={open.sold} isOpen onClose={close} />}
        </>
      )}
      {open?.what === 'price' && price && (
        <price.PriceSheet itemId={open.itemId} others={undefined} offers={all} onClose={close} />
      )}
    </>
  );
}

/** The copy of the own cards, in the words of a request, for the one line about what did not come. */
const stockAsked = ({ loadedAt, isLoading, error, reload }: ReturnType<typeof useCopy>) => ({
  route: 'GET /v1/items' as const,
  data: loadedAt > 0 ? true : undefined,
  error,
  isOld: loadedAt > 0 && error !== null,
  loadedAt,
  isLoading,
  reload,
});
