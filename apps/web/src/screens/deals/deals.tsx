'use client';
import './deals.css';

import { useQueries, type UseQueryOptions } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import type { Answer, ApiError } from '../../api/call.ts';
import { callFor } from '../../api/needs.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { usePush } from '../../offline/push.ts';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { useCollection, useMe, useSettings, useShop, useSide } from '../../person.tsx';
import { useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { spanText } from '../../text/states.ts';
import { MyBids } from './MyBids.tsx';
import { DealRows, isUnanswered, OfferRow, SaleRow, ThreadRow } from './rows.tsx';
import { sortDeals } from './turns.ts';
import { WATCH_MS } from './watched.ts';

/** closed belongs to pending, which has a link to it. */
const TABS = {
  pending: Pending,
  purchases: Purchases,
  sales: Sales,
  messages: Messages,
  closed: Closed,
};
type Tab = keyof typeof TABS;
const LABELS = [
  ['pending', 'Pending'],
  ['purchases', 'Purchases'],
  ['sales', 'Sales'],
  ['messages', 'Messages'],
] as const;

export default function Deals() {
  const asked = useAddress().query.get('tab') ?? '';
  const tab = Object.hasOwn(TABS, asked) ? (asked as Tab) : 'pending'; // it is one of them
  const waiting = useWaitingNow();
  const all = Object.values(waiting).join();
  const Content = TABS[tab];
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On a small phone not all of them fit, and a number makes them wider.
    tabs.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tab, all]);
  return (
    <Frame
      title="Deals"
      under={
        <div className="deal-tabs" ref={tabs}>
          <Chips
            label="Deals"
            isPlain
            chips={LABELS.map(([one, label]) => ({
              label: waiting[one] > 0 ? `${label} (${waiting[one]})` : label,
              isOn: one === (tab === 'closed' ? 'pending' : tab),
              href: `/deals?tab=${one}`,
            }))}
          />
        </div>
      }
    >
      <div className="stack narrow">
        <Content />
      </div>
    </Frame>
  );
}

// ---- What the page asks for. The same things several times, which is one request each. ----

/** As many as one request brings. */
const limit = 100;

const SALES = 'GET /v1/sales';
/** What is not over: first what this person has bought, and then what each of their shops has sold. */
function useOpenSales() {
  const { call } = useServices();
  const shops = useMe()?.sellers ?? [];
  const chosen = useShop()?.sellerId;
  const sides = [
    { as: 'buyer' } as const,
    ...shops.map(({ sellerId }) => ({ as: 'seller', sellerId }) as const),
  ];
  const all = useQueries({
    queries: sides.map((side): UseQueryOptions<Answer<typeof SALES>, ApiError> => {
      const input = { query: { ...side, open: 'true', limit } } as const;
      return {
        queryKey: [SALES, input],
        queryFn: ({ signal }) => callFor(call, SALES, input, { signal }),
      };
    }),
  });
  const [bought, ...sold] = all;
  return { all, bought, sold: sold[shops.findIndex(({ sellerId }) => sellerId === chosen)] };
}

/** Who writes about what: this person to sellers, others to their shop, or others about the cards that they only show. */
type Talk = 'buying' | 'selling' | 'own';
/** What keeps the cards of somebody without a shop of their own. What people write about those is in no shop. */
function useOwnCards(): string | undefined {
  const sellerId = useCollection()?.sellerId;
  const isShop = useMe()?.sellers.some((shop) => shop.sellerId === sellerId) ?? false;
  return isShop ? undefined : sellerId;
}
/** `watched`: the side that somebody looks at. */
function useThreads(watched?: Talk) {
  const ofSeller = (sellerId: string | undefined) =>
    sellerId === undefined ? 'skip' : ({ query: { side: 'selling', sellerId, limit } } as const);
  const how = (side: Talk) => ({ every: watched === side ? WATCH_MS : undefined });
  return {
    buying: useList('GET /v1/threads', { query: { side: 'buying', limit } }, how('buying')),
    selling: useList('GET /v1/threads', ofSeller(useShop()?.sellerId), how('selling')),
    own: useList('GET /v1/threads', ofSeller(useOwnCards()), how('own')),
  };
}
const unanswered = ({ data = [] }: ReturnType<typeof useThreads>['buying']): number =>
  data.flatMap(({ threads }) => threads).filter(isUnanswered).length;

const PENDING = { query: { tab: 'pending', limit } } as const;

/**
 * How many things in each tab wait for this person. The API counts only answers, and for whoever sells that is the number in
 * the menu too. A buyer has come from Home, where a card that is on hold for them counts: so it is what stands under "Your
 * turn", from the same list.
 */
function useWaitingNow(): Record<(typeof LABELS)[number][0], number> {
  const isBuyer = useSide() === 'buyer';
  const { data } = useAnswer(
    'GET /v1/deals',
    isBuyer ? 'skip' : { query: { tab: 'pending', limit: 1 } },
  );
  const pending = useList('GET /v1/deals', isBuyer ? PENDING : 'skip').data;
  const { all, bought, sold } = useOpenSales();
  const { buying, selling, own } = useThreads();
  const turns = (of: typeof bought) =>
    of?.data?.sales.filter(({ isYourTurn }) => isYourTurn).length ?? 0;
  const answers = data === undefined ? 0 : data.waiting + data.waitingSales + data.paymentProblems;
  return {
    pending: pending === undefined ? answers : yoursAndTheirs(pending, all).yours.length,
    purchases: turns(bought),
    sales: turns(sold),
    messages: unanswered(buying) + unanswered(selling) + unanswered(own),
  };
}

const yoursAndTheirs = (
  pages: readonly Answer<'GET /v1/deals'>[],
  sales: ReturnType<typeof useOpenSales>['all'],
) =>
  sortDeals(
    pages.flatMap((page) => page.deals),
    sales.flatMap(({ data }) => data?.sales ?? []),
  );

// ---- The tabs ----

/** An offer at a table is over in half an hour. Nobody hears of it when the phone is in a pocket. */
function Silent() {
  const sellerId = useShop()?.sellerId;
  const push = usePush();
  const minutes = useSettings()?.times.boothOfferMinutes;
  const isLoud = push.state === 'on';
  const { data } = useAnswer(
    'GET /v1/seller/booths',
    sellerId === undefined || isLoud ? 'skip' : { query: { sellerId } },
  );
  const isAtShow = data?.booths.some(({ show, status }) => show.isOn && status !== 'refused');
  if (!isAtShow || isLoud) return null;
  return (
    <Note
      kind="warn"
      text={`For now this phone tells you nothing while the app is closed. An offer lasts ${spanText(minutes)}.`}
      {...(push.state === 'off' && { action: { label: 'Tell me', onTap: push.turnOn } })}
    />
  );
}

function Pending() {
  const deals = useList('GET /v1/deals', PENDING, { every: WATCH_MS });
  // Of all shops, like the offers and the number on the tab: whoever waits in one of them must not be forgotten.
  const { all } = useOpenSales();
  const missing = all.find(({ data }) => data === undefined);
  return (
    <>
      <Silent />
      <Loaded by={deals}>
        {(pages) => {
          const { yours, theirs } = yoursAndTheirs(pages, all);
          return (
            <>
              {yours.length > 0 && (
                <section className="stack tight">
                  <h2>Your turn</h2>
                  <DealRows deals={yours} onEnd={deals.reload} />
                </section>
              )}
              {theirs.length > 0 && (
                <section className="stack tight">
                  <h2>The other side</h2>
                  <DealRows deals={theirs} onEnd={deals.reload} />
                </section>
              )}
              {missing?.error === null && <Loading />}
              {missing?.error && (
                <Refused
                  by={{
                    route: SALES,
                    error: missing.error,
                    reload: () => run(missing.refetch),
                  }}
                />
              )}
              {missing === undefined && yours.length + theirs.length === 0 && (
                <Empty text="Nothing waits. Open a card and make an offer.">
                  <Button kind="second" href="/cards">
                    All cards
                  </Button>
                </Empty>
              )}
            </>
          );
        }}
      </Loaded>
      <More list={deals} />
      <MyBids />
      <Button href="/deals?tab=closed">Offers that are over</Button>
    </>
  );
}

function Closed() {
  const deals = useList('GET /v1/deals', { query: { tab: 'closed' } });
  return (
    <>
      <h2>Offers that are over</h2>
      <Loaded by={deals}>
        {([first, ...others]) =>
          first === undefined || first.deals.length === 0 ? (
            <Empty text="No offer is over yet." />
          ) : (
            <ul className="rows">
              {[first, ...others].flatMap((page) =>
                page.deals.map((offer) => (
                  <OfferRow key={offer.id} offer={offer} onEnd={deals.reload} />
                )),
              )}
            </ul>
          )
        }
      </Loaded>
      <More list={deals} />
    </>
  );
}

function Purchases() {
  return <SalesList input={{ query: { as: 'buyer' } }} empty="Nothing bought yet." />;
}

function Sales() {
  const sellerId = useShop()?.sellerId;
  if (sellerId === undefined) return <Empty text="Nothing sold yet." />;
  return (
    <>
      <WorkingFor />
      <SalesList input={{ query: { as: 'seller', sellerId } }} empty="Nothing sold yet." />
    </>
  );
}

function SalesList({
  input,
  empty,
}: {
  input: { query: { as: 'buyer' | 'seller'; sellerId?: string } };
  empty: string;
}) {
  const list = useList('GET /v1/sales', input);
  return (
    <>
      <Loaded by={list}>
        {(pages) => {
          const sales = pages.flatMap((page) => page.sales);
          if (sales.length === 0) return <Empty text={empty} />;
          return (
            <ul className="rows">
              {sales.map((sale) => (
                <SaleRow key={sale.id} sale={sale} />
              ))}
            </ul>
          );
        }}
      </Loaded>
      <More list={list} />
    </>
  );
}

function Messages() {
  const hasShop = useShop() !== undefined;
  const asked = useAddress().query.get('side');
  // The same three requests as for the numbers on the tabs.
  const { own: known } = useThreads();
  const hasOwn = known.data?.some(({ threads }) => threads.length > 0) ?? false;
  const talks: { talk: Talk; text: string }[] = [
    ...(hasShop ? [{ talk: 'selling', text: 'To my shop' } as const] : []),
    ...(hasOwn ? [{ talk: 'own', text: 'About my cards' } as const] : []),
    { talk: 'buying', text: 'To sellers' },
  ];
  const side = (talks.find(({ talk }) => talk === asked) ?? talks[0])?.talk ?? 'buying';
  const all = useThreads(side);
  const list = all[side];
  // Which list comes first depends on whether anybody has written about the own cards. It must not change under a finger.
  if (!hasShop && known.data === undefined && known.isLoading) return <Loading />;
  return (
    <>
      {talks.length > 1 && (
        <Chips
          label="Which conversations"
          isPlain
          isWrapped
          chips={talks.map(({ talk, text }, index) => {
            const count = unanswered(all[talk]);
            return {
              label: count > 0 ? `${text} (${count})` : text,
              isOn: side === talk,
              href: `/deals?tab=messages${index === 0 ? '' : `&side=${talk}`}`,
            };
          })}
        />
      )}
      {side === 'selling' && <WorkingFor />}
      <Loaded by={list}>
        {(pages) => {
          const threads = pages.flatMap((page) => page.threads);
          if (threads.length === 0) return <Empty text="No messages yet." />;
          return (
            <ul className="rows">
              {threads.map((thread) => (
                <ThreadRow key={thread.id} thread={thread} />
              ))}
            </ul>
          );
        }}
      </Loaded>
      <More list={list} />
    </>
  );
}
