'use client';
import { useRef, useState } from 'react';

import type { Answer, Input } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { signInFirst } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { useWho } from '../../person.tsx';
import { go, useAddress } from '../../router.tsx';
import { gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { addressWith } from './filters.ts';
import { SalesChart } from './SalesChart.tsx';
import { type OneGrade, soldDay } from './SoldPrices.tsx';
import { WantSheet } from './WantSheet.tsx';

type History = Answer<'GET /v1/cards/{cardId}/sales-history'>;
type Range = Input<'GET /v1/cards/{cardId}/sales-history'>['query']['range'];

const RANGES: { range: Range; label: string; words: string }[] = [
  { range: '30d', label: '30D', words: 'the last 30 days' },
  { range: '90d', label: '90D', words: 'the last 90 days' },
  { range: '1y', label: '1Y', words: 'the last year' },
];
/** So many of the latest sales at once. */
const ROWS = 10;

export type HistoryOf =
  | {
      cardId: string;
      /** Two grades never mix. */
      grade: OneGrade;
      /**
       * For a page with more grades, while nobody has chosen one: whether this one has more sales in a year than each of
       * the others. Undefined when somebody has chosen it.
       */
      isMost?: boolean | undefined;
      /** The page is about this copy, and not about all of them. */
      itemId?: string;
    }
  | { boxId: string };

/** What a card in one grade, or a box, was sold for: a dot for each sale, a few numbers and the latest ones. */
export default function SalesHistory(of: HistoryOf) {
  const [range, setRange] = useState<Range>('90d');
  const isBox = 'boxId' in of;
  const ofCard = useAnswer(
    'GET /v1/cards/{cardId}/sales-history',
    isBox ? 'skip' : { path: { cardId: of.cardId }, query: { range, ...of.grade } },
  );
  const ofBox = useAnswer(
    'GET /v1/boxes/{boxId}/sales-history',
    isBox ? { path: { boxId: of.boxId }, query: { range } } : 'skip',
  );
  const asked = isBox ? ofBox : ofCard;
  const name = isBox ? 'This box' : (gradeText('raw' in of.grade ? null : of.grade) ?? 'Raw');

  // The numbers of another range keep their place until the new ones are here, so that the page does not jump. Only for a
  // moment does somebody see them. After that the page waits as every other one does.
  const [last, setLast] = useState({ data: asked.data, name });
  if (asked.data !== undefined && asked.data !== last.data) setLast({ data: asked.data, name });
  const isKept = last.name === name && last.data !== undefined;
  const isWaiting = asked.data === undefined && asked.error === null && isKept;
  const by = isWaiting ? { ...asked, data: last.data } : asked;

  const ranges = useRef<HTMLDivElement>(null);
  function showYear(): void {
    setRange('1y');
    ranges.current?.querySelector<HTMLElement>('button:last-of-type')?.focus(); // this button goes away
  }
  return (
    <div className="stack">
      <div className="line start sales-range" ref={ranges}>
        <Chips
          label="How far back"
          isWrapped
          chips={RANGES.map((one) => ({
            label: one.label,
            isOn: one.range === range,
            onTap: () => setRange(one.range),
          }))}
        />
        <p role="status">{asked.data && countText(asked.data.count)}</p>
      </div>
      {!isBox && of.isMost !== undefined && (
        <p>
          {of.isMost ? `${name} has the most sales in the last year.` : `This is ${name}.`} Choose
          another grade above.
        </p>
      )}
      <Loaded by={by} shapes="page">
        {(history) => (
          <div className={isWaiting ? 'sales-waits' : undefined}>
            {isWaiting && <Loading key={range} shapes="page" onAgain={asked.reload} />}
            <div className="stack">
              {history.count === 0 ? (
                <None range={history.range} onYear={showYear} />
              ) : (
                <Sold key={`${name} ${history.range}`} name={name} history={history} />
              )}
            </div>
          </div>
        )}
      </Loaded>
      {!isBox && by.data?.card && <Tell {...of} card={by.data.card} />}
      <p className="muted">Sales at a table are not counted.</p>
    </div>
  );
}

const countText = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'sale' : 'sales'}`;

function None({ range, onYear }: { range: Range; onYear: () => void }) {
  return (
    <>
      <p>No sales in {RANGES.find((one) => one.range === range)?.words}.</p>
      {range !== '1y' && <Button onTap={onYear}>Show 1 year</Button>}
    </>
  );
}

function Sold({ name, history }: { name: string; history: History }) {
  const { from, to, count, highCents, lowCents, last, points } = history;
  const [rows, setRows] = useState(ROWS);
  return (
    <>
      <SalesChart title={name} sales={points} from={from} to={to} count={count} />
      <dl className="sales-facts">
        <div>
          <dt>High</dt>
          <dd>{money(highCents ?? 0)}</dd>
        </div>
        <div>
          <dt>Low</dt>
          <dd>{money(lowCents ?? 0)}</dd>
        </div>
        {last && (
          <div>
            <dt>Last sale</dt>
            <dd>
              {money(last.totalCents)} <span className="muted">{soldDay(last.soldOn)}</span>
            </dd>
          </div>
        )}
      </dl>
      <section className="stack tight" aria-label="Latest sales">
        <h3>Latest sales</h3>
        <dl className="facts">
          {points.slice(0, rows).map(({ soldOn, totalCents }, index) => (
            // They have no id, because it would lead to the person who has bought it.
            <div key={index}>
              <dt>{soldDay(soldOn)}</dt>
              <dd>{money(totalCents)}</dd>
            </div>
          ))}
        </dl>
        {rows < points.length && (
          <Button onTap={() => setRows(rows + ROWS)}>
            More<span className="sr"> sales</span>
          </Button>
        )}
      </section>
    </>
  );
}

type TellProps = Extract<HistoryOf, { cardId: string }> & { card: NonNullable<History['card']> };

/** The alert for this card in this grade. */
function Tell({ grade, itemId, card }: TellProps) {
  const [isOpen, setOpen] = useState(false);
  const { state } = useWho();
  const { path } = useAddress();
  function tell(): void {
    if (state !== 'nobody' && state !== 'no_account') return setOpen(true);
    // They come back to this page, which then opens the alert for the same grade.
    go(
      itemId === undefined
        ? signInFirst(addressWith(path, grade), { what: 'want' })
        : signInFirst(path, { what: 'want', itemId }),
    );
  }
  return (
    <div className="sales-alert">
      <Button icon="bell" onTap={tell}>
        Tell me when one is for sale
      </Button>
      <WantSheet
        card={card}
        like={'raw' in grade ? 'raw' : grade}
        isOpen={isOpen}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
