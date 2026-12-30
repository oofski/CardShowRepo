'use client';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';

import { type Room, Tooltip, useReading, useRoom } from '../../parts/chart-parts.tsx';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { money } from '../../text/money.ts';
import { soldDay } from '../../text/times.ts';
import type { Slab } from './rules.ts';
import { type History, type Product, type Range, useSales } from './use-sales.ts';
import { dayAt, DOT, drawWay, paidText, WAY_REMS } from './way.ts';

const RANGES: readonly { range: Range; label: string }[] = [
  { range: '30d', label: '30 days' },
  { range: '90d', label: '90 days' },
  { range: '1y', label: '1 year' },
];
const labelOf = (range: Range) => RANGES.find((one) => one.range === range)?.label ?? '';

interface SoldWayProps {
  product: Product;
  slab: Slab;
  /** The range that the rest of the page is about. */
  first: Range;
  /** +8% in 30 days */
  move: string | undefined;
}

/** The way of the price. All single sales stand below it on the page, for whoever wants to read them one by one. */
export default function SoldWay({ product, slab, first, move }: SoldWayProps) {
  const id = useId();
  const [range, setRange] = useState(first);
  const history = useSales(product, slab, range);
  return (
    <section className="market-chart" aria-labelledby={id}>
      <div className="market-chart-top">
        <h2 id={id}>Sold prices</h2>
        {move !== undefined && <p className="market-move">{move}</p>}
        <Chips
          label="How far back"
          isPlain
          isWrapped
          chips={RANGES.map((one) => ({
            label: one.label,
            isOn: one.range === range,
            onTap: () => setRange(one.range),
          }))}
        />
      </div>
      {/* It has its room from the start, so nothing below it moves when another range comes. */}
      <div className="market-way">
        <Loaded by={history} shapes="page">
          {(found) =>
            found.count === 0 ? (
              <Nothing range={found.range} onYear={() => setRange('1y')} />
            ) : (
              <Way key={found.range} history={found} />
            )
          }
        </Loaded>
      </div>
    </section>
  );
}

function Nothing({ range, onYear }: { range: Range; onYear: () => void }): ReactNode {
  return (
    <>
      <p>Not sold in the last {labelOf(range)}.</p>
      {range !== '1y' && <Button onTap={onYear}>Show 1 year</Button>}
    </>
  );
}

function Way({ history }: { history: History }) {
  const { box, room } = useRoom(WAY_REMS);
  return (
    <div className="market-room" ref={box}>
      {room && <Drawing history={history} room={room} />}
    </div>
  );
}

const day = (soldOn: string) => soldDay(soldOn).replace(/,.*/, '');
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/** Dec, and Jan 2027 where a year begins. */
const month = (soldOn: string) => {
  const [year, number = ''] = soldOn.split('-');
  return `${MONTHS[Number(number) - 1]}${number === '01' ? ` ${year}` : ''}`;
};

function Drawing({ history, room }: { history: History; room: Room }) {
  const { from, to, range, count, highCents, lowCents, last } = history;
  const sales = history.points.toReversed();
  const way = drawWay(sales, { from, to }, room, { money, day, month });
  const { left, right, lines, dates, days, path, dots, words, marks } = way;
  const { shown, setShown, keys, focusOf } = useReading(days.length);
  const pointed = shown === undefined ? undefined : days[shown];
  const label =
    `${count} ${count === 1 ? 'sale' : 'sales'} in ${labelOf(range)}, from ${money(lowCents ?? 0)} to ` +
    `${money(highCents ?? 0)}.${last ? ` The last one ${money(last.totalCents)}, ${soldDay(last.soldOn)}.` : ''}`;

  function show({ currentTarget, clientX }: MouseEvent<SVGSVGElement>) {
    setShown(dayAt(clientX - currentTarget.getBoundingClientRect().left, days));
  }
  return (
    <>
      {/* It is one stop for the key Tab, and its days are what has the focus. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */}
      <svg
        role="group"
        aria-label={label}
        {...keys}
        onPointerMove={(event) => {
          if (event.pointerType === 'mouse') show(event); // a finger may only want to scroll
        }}
        onClick={show}
      >
        <g aria-hidden="true">
          {lines.map(({ y, text }) => (
            <g key={y}>
              <path className="market-axis" d={`M${left} ${Math.round(y) + 0.5}H${right}`} />
              <text x={0} y={y} dy="0.35em">
                {text}
              </text>
            </g>
          ))}
          {dates.map(({ x, y, text, isEnd }) => (
            <text key={text} x={x} y={y} textAnchor={isEnd ? 'end' : undefined}>
              {text}
            </text>
          ))}
          {path !== '' && <path className="market-line" d={path} />}
          {pointed && <path className="market-rule" d={`M${pointed.x} ${way.top}V${way.base}`} />}
          {/* A line has its three dots, and a few sales have one each. */}
          {(path === '' ? dots : marks).map(({ x, y }, index) => (
            <circle key={index} className="market-dot" cx={x} cy={y} r={DOT} />
          ))}
          {words.map(({ x, y, text }) => (
            <text key={text} className="market-say" x={x} y={y}>
              {text}
            </text>
          ))}
        </g>
        {days.map(({ x, y, soldOn, prices }, index) => (
          <circle
            key={soldOn}
            className="market-day"
            cx={x}
            cy={y}
            r={DOT}
            role="img"
            aria-label={`${soldDay(soldOn)}: ${paidText(prices, money)}`}
            {...focusOf(index)}
          />
        ))}
      </svg>
      {pointed && (
        <Tooltip
          middle={pointed.x}
          top={pointed.y - DOT}
          room={room}
          value={paidText(pointed.prices, money)}
          when={soldDay(pointed.soldOn)}
        />
      )}
    </>
  );
}
