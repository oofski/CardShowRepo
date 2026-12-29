'use client';
import type { Grader } from '@app/domain';
import { lazy, Suspense, useId, useState } from 'react';

import type { Answer, Input } from '../../api/call.ts';
import { useList } from '../../api/use-answer.ts';
import { loadLater } from '../../later.ts';
import { Button } from '../../parts/Button.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { dayText } from '../../text/times.ts';
import type { HistoryOf } from './SalesHistory.tsx';

// Only for what was sold here. Most people never open it, and most cards have no sale.
const SalesHistory = lazy(() => loadLater(() => import('./SalesHistory.tsx')));

type Comps = Answer<'GET /v1/cards/{cardId}/comps'>;

interface CardProps {
  cardId: string;
  /** The copies that count: a grade, those without a slab, or all when it is empty. */
  copy: Pick<
    NonNullable<Input<'GET /v1/cards/{cardId}/comps'>['query']>,
    'grader' | 'grade' | 'raw'
  >;
}
/** An own card, also while nobody else sees it. Its card and its grade count as they are saved. */
interface OwnProps {
  itemId: string;
}

/** One grade, or the copies without a slab. */
export type OneGrade = { grader: Grader; grade: string } | { raw: 'true' };
type ChartOf = Omit<Extract<HistoryOf, { cardId: string }>, 'cardId'>;
interface ChartProps {
  /** What the chart is about, if there was a sale. Left out for a slab without a grade, which has none. */
  chart?: ChartOf | undefined;
  /** Whether there was one, on a page that knows it for each grade. Left out, the list says so. */
  wasSold?: boolean;
}

/**
 * What others have paid. Only few people look at it, so it is loaded when somebody opens it. A box has the chart alone,
 * because the API knows no other site for it. So show it only for one that was sold.
 */
export function SoldPrices(of: (CardProps & ChartProps) | { boxId: string }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <h2>Sold prices</h2>
      </summary>
      {'boxId' in of ? isOpen && <Chart {...of} /> : <InSoldPrices {...of} isOpen={isOpen} />}
    </details>
  );
}

const Chart = (of: HistoryOf) => (
  <Suspense fallback={<Loading shapes="page" />}>
    <SalesHistory {...of} />
  </Suspense>
);

/** What the panel has in it. The page of an own card has the panel itself, and loads this a moment later. */
export function InSoldPrices({
  isOpen,
  chart,
  wasSold,
  ...of
}: ((CardProps & ChartProps) | (OwnProps & { chart?: never; wasSold?: never })) & {
  isOpen: boolean;
}) {
  const isOwn = 'itemId' in of;
  const input = isOwn
    ? { path: { itemId: of.itemId } }
    : { path: { cardId: of.cardId }, query: of.copy };
  const list = useList(
    isOwn ? 'GET /v1/items/{itemId}/comps' : 'GET /v1/cards/{cardId}/comps',
    isOpen ? input : 'skip',
  );
  if (!isOpen) return null;
  // The chart goes by day and the list by time, so the page shows only one of them (D63).
  const hasChart = !isOwn && chart && (wasSold ?? (list.data?.[0]?.count ?? 0) > 0);
  const others = (
    // The chart says by itself that it is from before the connection was lost.
    <Loaded by={hasChart ? { ...list, isOld: false } : list}>
      {(pages) => (
        <div className="stack">
          {!hasChart && (
            <>
              {pages[0] && <Sales {...pages[0]} sales={pages.flatMap(({ sales }) => sales)} />}
              <More list={list} />
            </>
          )}
          {pages[0] && <SoldLinks {...pages[0].elsewhere} />}
        </div>
      )}
    </Loaded>
  );
  if (!hasChart) return others;
  return (
    <div className="stack">
      <Chart cardId={of.cardId} {...chart} />
      {others}
    </div>
  );
}

function Sales({ sales, count, days }: Pick<Comps, 'sales' | 'count' | 'days'>) {
  const { appName } = useServices().app;
  // What was paid at a booth is not public, so this does not say that nobody has sold one.
  if (sales.length === 0) return <p className="muted">We have no sold prices for this one yet.</p>;
  return (
    <>
      <p className="muted">
        {count.toLocaleString('en-US')} {count === 1 ? 'sale' : 'sales'} on {appName} in the last{' '}
        {days} days. Sales at a booth are not counted.
      </p>
      <dl className="facts">
        {sales.map(({ slab, totalCents, soldOn }, index) => (
          // They have no id, because it would lead to the person who has bought it.
          <div key={index}>
            <dt>
              {gradeText(slab) ?? 'Raw'}, {soldDay(soldOn)}
            </dt>
            <dd>{money(totalCents)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** It is only a day, so it is the same one on every clock: noon of that day where the phone is. */
export const soldDay = (day: string): string => dayText(`${day}T12:00`);

/** The ways to other sites, and what to look for there. The name of a site stands beside its link, see routes/market.ts. */
export function SoldLinks({ words, sites }: Comps['elsewhere']) {
  const id = useId();
  const copy = async () => {
    await navigator.clipboard.writeText(words);
    toast('The words are copied.');
  };
  return (
    <div>
      {sites.map(({ site, url }, index) => (
        <p key={site} className="line start">
          <a
            className="out"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-describedby={`${id}-${index}`}
          >
            Look up sold prices
          </a>
          <span className="muted" id={`${id}-${index}`}>
            {site}
          </span>
        </p>
      ))}
      {sites.some(({ hasSearch }) => !hasSearch) && (
        <>
          <p className="muted">Type this there: {words}</p>
          <Button icon="copy" onTap={copy}>
            Copy the words
          </Button>
        </>
      )}
    </div>
  );
}
