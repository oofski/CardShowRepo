'use client';
import type { Answer } from '../../api/call.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { Badge } from '../../parts/Badge.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { money } from '../../text/money.ts';
import { dateIn, dayText, showDay } from '../../text/times.ts';
import { type Days, phoneZone } from './days.ts';

type Report = Pick<
  Answer<'GET /v1/seller/pnl'>,
  'ofKnownCost' | 'withoutCost' | 'refunded' | 'expensesCents' | 'profitCents'
>;
type SoldItem = Answer<'GET /v1/seller/pnl/items'>['sales'][number];

const salesText = (count: number): string => `${count} ${count === 1 ? 'sale' : 'sales'}`;

/** The numbers of the API, one below the other, so that somebody can add them up. The app works out none of them. */
function Sums({ report }: { report: Report }) {
  const { ofKnownCost, withoutCost, refunded, expensesCents, profitCents } = report;
  const { count, revenueCents, feesCents, costCents } = ofKnownCost;
  return (
    <>
      <dl className="facts">
        <div>
          <dt>{salesText(count)}</dt>
          <dd>{money(revenueCents)}</dd>
        </div>
        {feesCents > 0 && (
          <div>
            <dt>Fees</dt>
            <dd>{money(-feesCents)}</dd>
          </div>
        )}
        <div>
          <dt>What the cards cost</dt>
          <dd>{money(-costCents)}</dd>
        </div>
        <div>
          <dt>Expenses</dt>
          <dd>{money(-expensesCents)}</dd>
        </div>
        <div className="sum">
          <dt>{profitCents < 0 ? 'Loss' : 'Profit'}</dt>
          <dd>{money(Math.abs(profitCents))}</dd>
        </div>
      </dl>
      {withoutCost.count > 0 && (
        <p>
          <b>
            {salesText(withoutCost.count)} for {money(withoutCost.revenueCents)}{' '}
            {withoutCost.count === 1 ? 'has' : 'have'} no cost, so{' '}
            {withoutCost.count === 1 ? 'it is' : 'they are'} not counted.
          </b>
        </p>
      )}
      {refunded.count > 0 && (
        <p>
          {salesText(refunded.count)} for {money(refunded.revenueCents)}{' '}
          {refunded.count === 1 ? 'was' : 'were'} paid back, and{' '}
          {refunded.count === 1 ? 'is' : 'are'} not counted.
        </p>
      )}
    </>
  );
}

/** `salesHref`: where somebody fills in what a card cost. */
export function Profit({ days, salesHref }: { days: Days; salesHref: string }) {
  const report = useAnswer('GET /v1/seller/pnl', { query: { ...days, timeZone: phoneZone() } });
  return (
    <Loaded by={report} shapes="page">
      {(data) => {
        const { count, costCents, withoutCostCount } = data.onHand;
        return (
          <>
            <section className="panel stack tight">
              <h2>Profit</h2>
              <Sums report={data} />
            </section>
            {data.withoutCost.count > 0 && (
              <Note
                kind="info"
                text="Fill in what these cards cost, and the profit is right."
                action={{ label: 'Show the sales', href: salesHref }}
              />
            )}
            <section className="panel stack tight">
              <h2>Not sold yet</h2>
              <dl className="facts">
                <div>
                  <dt>{count === 1 ? 'Card' : 'Cards'}</dt>
                  <dd>{count.toLocaleString('en-US')}</dd>
                </div>
                <div>
                  <dt>What they cost</dt>
                  <dd>{money(costCents)}</dd>
                </div>
                {withoutCostCount > 0 && (
                  <div>
                    <dt>Without a cost</dt>
                    <dd>{withoutCostCount.toLocaleString('en-US')}</dd>
                  </div>
                )}
              </dl>
            </section>
          </>
        );
      }}
    </Loaded>
  );
}

/** Every sale with what it brought. A cost that is missing is filled in on the page of the card. */
export function SalesList({ days }: { days: Days }) {
  const list = useList('GET /v1/seller/pnl/items', {
    query: { ...days, timeZone: phoneZone() },
  });
  const sales = list.data?.flatMap((page) => page.sales) ?? [];
  return (
    <Loaded by={list}>
      {() =>
        sales.length === 0 ? (
          <Empty text="No sales in this time." />
        ) : (
          <>
            <ul className="rows">
              {sales.map((sale) => (
                <CardRow
                  key={sale.id}
                  item={sale.item.title ?? 'A slab without a name'}
                  href={`/inventory/${sale.item.id}`}
                >
                  <SaleSums sale={sale} />
                </CardRow>
              ))}
            </ul>
            <More list={list} />
          </>
        )
      }
    </Loaded>
  );
}

function SaleSums({ sale }: { sale: SoldItem }) {
  const { revenueCents, feesCents, costCents, profitCents, show, soldAt } = sale;
  return (
    <>
      <span>
        {money(revenueCents)}
        {feesCents > 0 && `, fees ${money(feesCents)}`}
        {costCents !== null && `, cost ${money(costCents)}`}
      </span>
      {profitCents === null ? (
        <span>
          <Badge kind="warn">Add what it cost</Badge>
        </span>
      ) : (
        <b>
          {profitCents < 0 ? 'Loss' : 'Profit'} {money(Math.abs(profitCents))}
        </b>
      )}
      <span className="muted">{[dayText(soldAt), show?.name].filter(Boolean).join(' · ')}</span>
    </>
  );
}

/** Which show was worth the way. */
export function ShowList() {
  const list = useList('GET /v1/seller/pnl/shows', {});
  const shows = list.data?.flatMap((page) => page.shows) ?? [];
  const others = list.data?.[0]?.withoutShow;
  return (
    <Loaded by={list} shapes="page">
      {() => (
        <>
          {shows.length === 0 && <Empty text="No show with a sale or an expense yet." />}
          {shows.map(({ show, ...report }) => (
            <section key={show.id} className="panel stack tight">
              <h2>{show.name}</h2>
              <p className="muted">{showDay(dateIn(show.timeZone, show.startsAt))}</p>
              <Sums report={report} />
            </section>
          ))}
          <More list={list} />
          {others && (
            <section className="panel stack tight">
              <h2>Without a show</h2>
              <Sums report={others} />
            </section>
          )}
        </>
      )}
    </Loaded>
  );
}
