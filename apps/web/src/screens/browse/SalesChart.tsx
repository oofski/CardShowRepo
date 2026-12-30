'use client';
import './sales-chart.css';
import { type MouseEvent, useId } from 'react';

import { Axis, type Room, Tooltip, useReading, useRoom } from '../../parts/chart-parts.tsx';
import { money } from '../../text/money.ts';
import { soldDay } from '../../text/times.ts';
import { shortDollars } from '../admin/numbers.ts';
import { drawSales, nearestTo, RADIUS, type Sale } from './sales-chart.ts';

interface SalesChartProps {
  title: string;
  /** The newest first, as the API sends them. */
  sales: readonly Sale[];
  /** The first and the last day of the range. */
  from: string;
  to: string;
  /** All sales of the range, also those that are not among `sales`. */
  count: number;
}

/** One dot for each sale. Its table has the same numbers for whoever wants to read them one by one. */
export function SalesChart({ title, sales, from, to, count }: SalesChartProps) {
  const id = useId();
  const { box, room } = useRoom();
  return (
    <figure className="dash-chart" aria-labelledby={id}>
      <figcaption className="line start">
        <h3 id={id}>{title}</h3>
        <span className="muted">each dot is one sale</span>
      </figcaption>
      <div className="dash-plot" ref={box}>
        {/* The keys begin at the newest sale of each range. */}
        {room && (
          <Dots
            key={from}
            label={title}
            sales={sales.toReversed()}
            from={from}
            to={to}
            room={room}
          />
        )}
      </div>
      {sales.length < count && (
        <p className="muted">
          The newest {sales.length.toLocaleString('en-US')} of {count.toLocaleString('en-US')}{' '}
          sales.
        </p>
      )}
      <details>
        <summary>Show as a table</summary>
        <table className="dash-table sales-table">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Price</th>
            </tr>
          </thead>
          <tbody>
            {sales.map(({ soldOn, totalCents }, index) => (
              // They have no id, because it would lead to the person who has bought it.
              <tr key={index}>
                <th scope="row">{soldDay(soldOn)}</th>
                <td>{money(totalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

type DotsProps = Pick<SalesChartProps, 'sales' | 'from' | 'to'> & { label: string; room: Room };

/** `sales`: the oldest first. */
function Dots({ label, sales, from, to, room }: DotsProps) {
  const chart = drawSales(sales, { from, to }, room, { textOf: shortDollars, unit: 100 });
  const { shown, setShown, keys, focusOf } = useReading(sales.length);
  const [dot, sale] = shown === undefined ? [] : [chart.dots[shown], sales[shown]];
  const day = soldDay(from);

  function show({ currentTarget, clientX, clientY }: MouseEvent<SVGSVGElement>) {
    const { left, top } = currentTarget.getBoundingClientRect();
    setShown(nearestTo({ x: clientX - left, y: clientY - top }, chart.dots));
  }
  return (
    <>
      {/* It is one stop for the key Tab, and its dots are what has the focus. */}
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
        <Axis chart={chart} days={[day, day.replace(/,.*/, '')]} rem={room.rem} />
        {chart.path !== '' && <path className="sales-line" d={chart.path} />}
        {chart.dots.map(({ x, y }, index) => {
          const { soldOn, totalCents } = sales[index] ?? { soldOn: from, totalCents: 0 };
          return (
            <circle
              key={index}
              className="sales-dot"
              cx={x}
              cy={y}
              r={RADIUS}
              role="img"
              aria-label={`${soldDay(soldOn)}: ${money(totalCents)}`}
              {...focusOf(index)}
            />
          );
        })}
        {/* On top of the others, which can lie over the one that is meant. */}
        {dot && <circle className="sales-ring" cx={dot.x} cy={dot.y} r={RADIUS + 2} />}
      </svg>
      {dot && sale && (
        <Tooltip
          middle={dot.x}
          top={dot.y - RADIUS}
          room={room}
          value={money(sale.totalCents)}
          when={soldDay(sale.soldOn)}
        />
      )}
    </>
  );
}
