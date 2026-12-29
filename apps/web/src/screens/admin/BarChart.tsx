'use client';
import { useId } from 'react';

import { Axis, Tooltip, useReading, useRoom } from '../../parts/chart-parts.tsx';
import { drawChart } from './chart.ts';
import { type Span, spanText } from './numbers.ts';

export interface Slot extends Span {
  value: number;
}

interface BarChartProps {
  title: string;
  /** What one bar is: a day or a week. */
  every: 'day' | 'week';
  /** The oldest first. The last one ends today. */
  slots: readonly Slot[];
  /** For a word on its own. */
  textOf: (value: number) => string;
  /** For the few numbers in the chart. */
  shortOf: (value: number) => string;
  /** The smallest step of the axis: 100 for cents. */
  unit?: number;
}

/** One number over time. Its table has the same numbers for whoever wants to read them one by one. */
export function BarChart({ title, every, slots, textOf, shortOf, unit = 1 }: BarChartProps) {
  const id = useId();
  const isEmpty = slots.every(({ value }) => value === 0);
  return (
    <figure className="panel dash-chart" aria-labelledby={id}>
      <figcaption className="line start">
        <h3 id={id}>{title}</h3>
        <span className="muted">each {every}</span>
      </figcaption>
      {isEmpty ? (
        <p className="dash-plot dash-nothing">Nothing yet</p>
      ) : (
        <>
          <Bars
            label={`${title}, each ${every}`}
            slots={slots}
            textOf={textOf}
            shortOf={shortOf}
            unit={unit}
          />
          <details>
            <summary>Show as a table</summary>
            <table className="dash-table">
              <thead>
                <tr>
                  <th scope="col">{every === 'day' ? 'Day' : 'Week'}</th>
                  <th scope="col">{title}</th>
                </tr>
              </thead>
              <tbody>
                {slots.map((slot) => (
                  <tr key={slot.from}>
                    <th scope="row">{spanText(slot)}</th>
                    <td>{textOf(slot.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </figure>
  );
}

type BarsProps = Required<Pick<BarChartProps, 'slots' | 'textOf' | 'shortOf' | 'unit'>> & {
  label: string;
};

function Bars({ label, slots, textOf, shortOf, unit }: BarsProps) {
  const { box, room } = useRoom();
  const values = slots.map(({ value }) => value);
  const chart = room && drawChart(values, room, { textOf: shortOf, unit });
  const { shown, setShown, keys, focusOf } = useReading(slots.length);
  const [first] = slots;
  const day = first && spanText({ from: first.from, to: first.from });
  return (
    <div className="dash-plot" ref={box}>
      {room && chart && day !== undefined && (
        // It is one stop for the key Tab, and its bars are what has the focus.
        <svg role="group" aria-label={label} {...keys}>
          <Axis chart={chart} days={[day, day.slice(day.indexOf(' ') + 1)]} rem={room.rem} />
          {chart.bars.map(({ slot, path }, index) => {
            const { from, to, value } = slots[index] ?? { from: '', to: '', value: 0 };
            return (
              <g key={from}>
                {path !== '' && (
                  <path className={shown === index ? 'dash-bar dash-on' : 'dash-bar'} d={path} />
                )}
                <rect
                  className="dash-slot"
                  x={slot.x}
                  y={0}
                  width={slot.width}
                  height={chart.base}
                  role="img"
                  aria-label={`${spanText({ from, to })}: ${textOf(value)}`}
                  onPointerEnter={({ pointerType }) => {
                    if (pointerType === 'mouse') setShown(index); // a finger may only want to scroll
                  }}
                  onClick={() => setShown(index)}
                  {...focusOf(index)}
                />
              </g>
            );
          })}
          {/* The tooltip would cover a part of them. */}
          {(shown === undefined ? chart.marks : []).map(({ text, x, y, anchor }) => (
            <text key={x} className="dash-mark" x={x} y={y} textAnchor={anchor} aria-hidden="true">
              {text}
            </text>
          ))}
        </svg>
      )}
      {room && chart && shown !== undefined && (
        <Tooltip
          middle={chart.bars[shown]?.middle ?? 0}
          top={chart.bars[shown]?.top ?? 0}
          room={room}
          value={textOf(values[shown] ?? 0)}
          when={spanText(slots[shown] ?? first ?? { from: '', to: '' })}
        />
      )}
    </div>
  );
}
