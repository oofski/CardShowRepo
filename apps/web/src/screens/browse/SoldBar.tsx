'use client';
import './sold-bar.css';
import { type FocusEvent, useId, useLayoutEffect, useRef, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Badge } from '../../parts/Badge.tsx';
import { usePayments } from '../../person.tsx';
import { cameBack, Link } from '../../router.tsx';
import { cardName, gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { soldDay } from '../../text/times.ts';
import type { Filters } from './filters.ts';

type Sale = Answer<'GET /v1/feed'>['sales'][number];

const NEWEST = { query: { limit: 20 } };

/**
 * What sold lately, on All cards and only as long as nobody looks for something. The API says from how many sales on
 * (D45). It asks once and not every few seconds. All cards draws it together with the cards.
 */
export function SoldBar({ filters: { sort: _sort, ...filters } }: { filters: Filters }) {
  const isWanted = usePayments() && Object.keys(filters).length === 0;
  const { data } = useAnswer('GET /v1/feed', isWanted ? NEWEST : 'skip');
  // Known from before, so nobody has seen the cards without it yet. After an answer without a bar somebody may have.
  const [isAtOnce] = useState(data?.showBar === true);
  return data?.showBar && <Bar sales={data.sales} isAtOnce={isAtOnce} />;
}

function Bar({ sales, isAtOnce }: { sales: readonly Sale[]; isAtOnce: boolean }) {
  const id = useId();
  const home = useAmongCards(isAtOnce);
  return (
    <div hidden ref={home}>
      <li className="sold-bar">
        <h2 id={id}>Sold lately</h2>
        <ul aria-labelledby={id}>
          {sales.map((sale, index) => (
            // A sale has no id here, because it would lead to the people behind it.
            <Sold key={index} sale={sale} />
          ))}
        </ul>
      </li>
    </div>
  );
}

/** Browsers leave a link that is half out of view where it is. Only for the keys: under a finger nothing may move. */
function showWhole({ currentTarget: link }: FocusEvent): void {
  if (link.matches(':focus-visible')) link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Never who has bought it, although the API can name them: whoever wants to know that opens the page of all sales. */
function Sold({ sale }: { sale: Sale }) {
  const { card, sealedProduct, slab, totalCents, earlierCents, soldOn } = sale;
  const { line1, line2, line3 } = cardName(sale);
  const change = earlierCents === null ? 0 : totalCents - earlierCents;
  const way = change > 0 ? 'up' : 'down';
  return (
    <li>
      <Link
        href={card ? `/cards/${card.id}` : `/boxes/${sealedProduct?.id ?? ''}`}
        onFocus={showWhole}
      >
        <span className="what">
          <span className="line start">
            <b>{line1}</b>
            <Badge kind="grade">{sealedProduct ? 'Sealed' : (gradeText(slab) ?? 'Raw')}</Badge>
          </span>
          <span className="muted">{line3 === '' ? line2 : `${line2} · ${line3}`}</span>
        </span>
        <span className="paid">
          <span className="line start">
            <b>{money(totalCents)}</b>
            {change !== 0 && (
              <span className={way}>
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d={change > 0 ? 'M12 20V5M5 12l7-7 7 7' : 'M12 4v15M5 12l7 7 7-7'} />
                </svg>
                {way}
              </span>
            )}
          </span>
          <span className="muted">{soldDay(soldOn)}</span>
        </span>
      </Link>
    </li>
  );
}

/** Moves the bar without losing how far somebody has swiped it, nor which sale the keys are at. */
function moveInto(
  grid: Element & Partial<Pick<Document, 'moveBefore'>>,
  bar: HTMLElement,
  next: Element | null,
): void {
  if (grid.moveBefore) {
    grid.moveBefore(bar, next);
    return;
  }
  // Not every browser can do that. The others only take it out and put it in again.
  const { scrollLeft } = bar;
  const { activeElement: focused } = document;
  grid.insertBefore(bar, next);
  bar.scrollLeft = scrollLeft;
  if (focused instanceof HTMLElement && bar.contains(focused)) {
    focused.focus({ preventScroll: true });
  }
}

/** How many rows of cards are above the bar. */
let lastRows: number | undefined;

/**
 * Puts the bar among the cards: below the first rows, one at least and as many as fill the screen. So no card that somebody
 * sees moves when it arrives. When they are further down by then, it comes in further down too.
 *
 * This is done by hand, because the list of cards belongs to the first page of the app, which has no room for it. React
 * finds the bar where it has made it when it takes it away: in `home`.
 */
function useAmongCards(isAtOnce: boolean) {
  const home = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [own, bar] = [home.current, home.current?.firstElementChild];
    const grid = own?.parentElement?.querySelector('.grid');
    if (!own || !grid || !(bar instanceof HTMLElement)) return;
    const tiles = () => [...grid.children].filter((one) => one !== bar);
    const inOneRow = () => getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const findRows = () => {
      // The page is still where the one before was, and goes to its own place in a moment.
      const above = isAtOnce ? scrollY : 0;
      const all = tiles();
      const below = all.findIndex((one) => one.getBoundingClientRect().top + above >= innerHeight);
      return Math.max(1, Math.ceil((below < 0 ? all.length : below) / inOneRow()));
    };
    // Whoever comes back finds the page as it was.
    const rows = (isAtOnce && cameBack() ? lastRows : undefined) ?? findRows();
    lastRows = rows;
    /**
     * In a wider window a row has more cards, and a list that loads again can have others. The keys and a screen reader go
     * by the order in the page.
     */
    const arrange = () => {
      const all = tiles();
      const above = Math.min(rows, Math.ceil(all.length / inOneRow()));
      const next = all[above * inOneRow()] ?? null;
      // So that it never leaves a hole in a row. Each row of cards has two lines of the grid: the cards, and their words.
      bar.style.gridRow = String(above * 2 + 1);
      if (bar.parentNode !== grid || bar.nextSibling !== next) moveInto(grid, bar, next);
    };
    arrange();
    const size = new ResizeObserver(arrange);
    size.observe(grid);
    const cards = new MutationObserver(arrange); // also hears of the bar itself, which is in its place by then
    cards.observe(grid, { childList: true });
    return () => {
      size.disconnect();
      cards.disconnect();
      own.append(bar);
    };
  }, [isAtOnce]);
  return home;
}
