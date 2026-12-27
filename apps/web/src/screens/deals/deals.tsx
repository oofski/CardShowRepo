'use client';
import './deals.css';

import { useEffect, useRef } from 'react';

import { useAnswer, useList } from '../../api/use-answer.ts';
import { usePush } from '../../offline/push.ts';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { useSettings, useShop } from '../../person.tsx';
import { useAddress } from '../../router.tsx';
import { spanText } from '../../text/states.ts';
import { MyBids } from './MyBids.tsx';
import { DealRows, isUnanswered, OfferRow, SaleRow, ThreadRow } from './rows.tsx';
import { sortDeals } from './turns.ts';
import { useReload } from './watched.ts';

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

function useOpenSales() {
  const sellerId = useShop()?.sellerId;
  return {
    bought: useAnswer('GET /v1/sales', { query: { as: 'buyer', open: 'true', limit } }),
    sold: useAnswer(
      'GET /v1/sales',
      sellerId === undefined ? 'skip' : { query: { as: 'seller', sellerId, open: 'true', limit } },
    ),
  };
}

function useThreads() {
  const sellerId = useShop()?.sellerId;
  return {
    buying: useList('GET /v1/threads', { query: { side: 'buying', limit } }),
    selling: useList(
      'GET /v1/threads',
      sellerId === undefined ? 'skip' : { query: { side: 'selling', sellerId, limit } },
    ),
  };
}
const unanswered = ({ data = [] }: ReturnType<typeof useThreads>['buying']): number =>
  data.flatMap(({ threads }) => threads).filter(isUnanswered).length;

/** How many things in each tab wait for this person. */
function useWaitingNow(): Record<(typeof LABELS)[number][0], number> {
  const { data } = useAnswer('GET /v1/deals', { query: { tab: 'pending', limit: 1 } }); // as for the tab below
  const { bought, sold } = useOpenSales();
  const { buying, selling } = useThreads();
  const turns = ({ data: sales }: typeof bought) =>
    sales?.sales.filter(({ isYourTurn }) => isYourTurn).length ?? 0;
  return {
    pending: data === undefined ? 0 : data.waiting + data.waitingSales + data.paymentProblems,
    purchases: turns(bought),
    sales: turns(sold),
    messages: unanswered(buying) + unanswered(selling),
  };
}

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
  const deals = useList('GET /v1/deals', { query: { tab: 'pending', limit } });
  const { bought, sold } = useOpenSales();
  useReload(deals.reload);
  return (
    <>
      <Silent />
      <WorkingFor />
      <Loaded by={deals}>
        {(pages) => {
          const sales = [...(bought.data?.sales ?? []), ...(sold.data?.sales ?? [])];
          const { yours, theirs } = sortDeals(
            pages.flatMap((page) => page.deals),
            sales,
          );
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
              {yours.length + theirs.length === 0 && (
                <Empty text="Nothing waits. Open a card and make an offer.">
                  <Button href="/cards">All cards</Button>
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
  const { buying, selling } = useThreads();
  const asked = useAddress().query.get('side');
  const side = asked === 'buying' || !hasShop ? 'buying' : 'selling';
  const list = side === 'buying' ? buying : selling;
  useReload(list.reload);
  const label = (text: string, count: number) => (count > 0 ? `${text} (${count})` : text);
  return (
    <>
      {hasShop && (
        <Chips
          label="Which conversations"
          isWrapped
          chips={[
            {
              label: label('To my shop', unanswered(selling)),
              isOn: side === 'selling',
              href: '/deals?tab=messages',
            },
            {
              label: label('To sellers', unanswered(buying)),
              isOn: side === 'buying',
              href: '/deals?tab=messages&side=buying',
            },
          ]}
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
