'use client';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';

import { AIR, type Chart, drawChart, type Room, startText } from './chart.ts';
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

/** As high as .dash-plot, in the size of the letters. So a change of that size is a change of the room too. */
const HEIGHT_REM = 11;

/** How much room there is, and undefined until the page has been laid out. */
function useRoom() {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room>();
  useEffect(() => {
    if (box.current === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setRoom({ width, height, rem: height / HEIGHT_REM });
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  return { box, room };
}

type BarsProps = Required<Pick<BarChartProps, 'slots' | 'textOf' | 'shortOf' | 'unit'>> & {
  label: string;
};

function Bars({ label, slots, textOf, shortOf, unit }: BarsProps) {
  const { box, room } = useRoom();
  const values = slots.map(({ value }) => value);
  const chart = room && drawChart(values, room, { textOf: shortOf, unit });
  const last = slots.length - 1;
  /** Whose tooltip shows. */
  const [touched, setShown] = useState<number>();
  const shown = touched !== undefined && touched <= last ? touched : undefined; // with other days there can be fewer
  /** The one that the key Tab leads to. The arrows lead from there to the others. */
  const [reached = last, setReached] = useState<number>();
  const [first] = slots;

  // A finger does not leave a bar as a mouse does. What a tap has shown goes when something else is touched.
  const isShown = shown !== undefined;
  useEffect(() => {
    if (!isShown) return;
    const hide = ({ target }: PointerEvent) => {
      if (!(target instanceof Node && box.current?.contains(target))) setShown(undefined);
    };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [box, isShown]);

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === 'Escape') return setShown(undefined);
    const next = {
      ArrowLeft: Math.max(reached - 1, 0),
      ArrowRight: Math.min(reached + 1, last),
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault(); // the page would move
    event.currentTarget.querySelectorAll<SVGRectElement>('.dash-slot')[next]?.focus();
  }
  return (
    <div className="dash-plot" ref={box}>
      {room && chart && first && (
        // It is one stop for the key Tab, and its bars are what has the focus.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <svg
          role="group"
          aria-label={label}
          onKeyDown={onKeyDown}
          // Also when a finger begins to scroll the page. After a tap the click comes later, and shows it.
          onPointerLeave={() => setShown(undefined)}
        >
          <Lines chart={chart} from={first.from} rem={room.rem} />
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
                  tabIndex={index === Math.min(reached, last) ? 0 : -1}
                  onPointerEnter={({ pointerType }) => {
                    if (pointerType === 'mouse') setShown(index); // a finger may only want to scroll
                  }}
                  onClick={() => setShown(index)}
                  onFocus={() => {
                    setReached(index);
                    setShown(index);
                  }}
                  onBlur={() => setShown(undefined)}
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

const TODAY = 'Today';

function Lines({ chart, from, rem }: { chart: Chart; from: string; rem: number }) {
  const { left, right, base, lines } = chart;
  const day = spanText({ from, to: from });
  const start = startText([day, day.slice(day.indexOf(' ') + 1)], TODAY, chart, rem);
  return (
    <g aria-hidden="true">
      {lines.map(({ y, text }) => (
        <g key={y}>
          <path className="dash-line" d={`M${left} ${Math.round(y) + 0.5}H${right}`} />
          <text x={left - 8} y={y} dy="0.35em" textAnchor="end">
            {text}
          </text>
        </g>
      ))}
      <path className="dash-line" d={`M${left} ${Math.round(base) + 0.5}H${right}`} />
      {start !== undefined && (
        <text className="dash-day" x={left} y={base} dy="1.5em">
          {start}
        </text>
      )}
      <text className="dash-day" x={right - AIR} y={base} dy="1.5em" textAnchor="end">
        {TODAY}
      </text>
    </g>
  );
}

interface TooltipProps {
  middle: number;
  top: number;
  room: Room;
  value: string;
  when: string;
}

/**
 * Above its bar, and never beyond the sides of the chart. When there is not enough room above the bar, it covers a part
 * of it, and not the title of the chart. The bar says the same to a screen reader.
 */
function Tooltip({ middle, top, room: { width, height }, value, when }: TooltipProps) {
  const share = (middle / width) * 100;
  return (
    <div className="dash-above" style={{ bottom: height - top + 8 }} aria-hidden="true">
      <p className="dash-tip" style={{ left: middle, transform: `translateX(-${share}%)` }}>
        <b>{value}</b> <span>{when}</span>
      </p>
    </div>
  );
}
