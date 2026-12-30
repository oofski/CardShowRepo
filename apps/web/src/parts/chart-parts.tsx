'use client';
import '../look/chart.css';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';

// What every chart of the app needs, on the dashboard and in "Sold prices": its room, its axis and its tooltip.

/** The room that the chart has. `rem`: how large the text is, which somebody can have set on their phone. */
export interface Room {
  width: number;
  height: number;
  rem: number;
}

/** Room at both ends of the drawing. Until our letters are there, others are used, and they are a little wider. */
export const AIR = 2;

/** The size of the letters in a chart: --text-s. */
export const sizeOf = ({ rem }: Pick<Room, 'rem'>): number => 0.875 * rem;
/** About as wide as our letters draw a number. All digits have the same width, and the M of $2M is wider. */
export const widthOf = (text: string, size: number): number =>
  (0.65 * text.length + 0.28 * (text.split('M').length - 1)) * size;
/** Letters are narrower than digits. */
export const widthOfWords = (text: string, size: number) => 0.6 * text.length * size;

/**
 * The upper end of the axis: the next round number that has a round half, so that both lines have a clean value. `unit` is
 * the smallest step: 1 for a count, 100 for cents.
 */
export function axisEnd(most: number, unit = 1): number {
  const wanted = Math.max(most / unit, 2);
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step = [1, 2, 4, 6, 8, 10].find((one) => one * power >= wanted) ?? 10;
  // Below 10 only even numbers have a whole half.
  return step * power * unit;
}

/** The two lines with their values, and the one on which everything stands. They go from left to right. */
export interface AxisLines {
  left: number;
  right: number;
  base: number;
  /** The lower one first. */
  lines: { y: number; text: string }[];
}

/**
 * What stands below the oldest day: the first of these texts that leaves some room before the word at the other end, and
 * nothing when the letters are too large for any of them.
 */
export function startText(
  texts: readonly string[],
  end: string,
  { left, right }: Pick<AxisLines, 'left' | 'right'>,
  rem: number,
): string | undefined {
  const size = sizeOf({ rem });
  const room = right - left - size - widthOfWords(end, size);
  return texts.find((text) => widthOfWords(text, size) <= room);
}

const TODAY = 'Today';

/** `days`: how the oldest day can be written, the longest text first. The newest one is always today. */
export function Axis({ chart, days, rem }: { chart: AxisLines; days: string[]; rem: number }) {
  const { left, right, base, lines } = chart;
  const start = startText(days, TODAY, chart, rem);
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

/** As high as .dash-plot, in the size of the letters. So a change of that size is a change of the room too. */
const HEIGHT_REM = 11;

/** How much room there is in `box`, and undefined until the page has been laid out. `rems`: how high its style makes it. */
export function useRoom(rems = HEIGHT_REM) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room>();
  useEffect(() => {
    if (box.current === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setRoom({ width, height, rem: height / rems });
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [rems]);
  return { box, room };
}

/**
 * Whose tooltip shows, and the one that the key Tab leads to: the last one at first. The arrows lead from there to the
 * others. Each of them has role="img" and a number, the oldest first.
 */
export function useReading(count: number) {
  const last = count - 1;
  const [touched, setShown] = useState<number>();
  const shown = touched !== undefined && touched <= last ? touched : undefined; // with other days there can be fewer
  const [reached = last, setReached] = useState<number>();
  const drawing = useRef<SVGSVGElement>(null);

  // A finger does not leave a bar as a mouse does. What a tap has shown goes when something else is touched.
  const isShown = shown !== undefined;
  useEffect(() => {
    if (!isShown) return;
    const hide = ({ target }: PointerEvent) => {
      if (!(target instanceof Node && drawing.current?.contains(target))) setShown(undefined);
    };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [isShown]);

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
    event.currentTarget.querySelectorAll<SVGElement>('[role="img"]')[next]?.focus();
  }
  return {
    shown,
    setShown,
    /** For the drawing. */
    keys: {
      ref: drawing,
      onKeyDown,
      // Also when a finger begins to scroll the page. After a tap the click comes later, and shows it.
      onPointerLeave: () => setShown(undefined),
    },
    /** For each thing in it. */
    focusOf: (index: number) => ({
      tabIndex: index === Math.min(reached, last) ? 0 : -1,
      onFocus: () => {
        setReached(index);
        setShown(index);
      },
      onBlur: () => setShown(undefined),
    }),
  };
}

interface TooltipProps {
  middle: number;
  top: number;
  room: Room;
  value: string;
  when: string;
}

/**
 * Above its bar or dot, and never beyond the sides of the chart. When there is not enough room above it, the tooltip covers
 * a part of it, and not the title of the chart. The bar or dot says the same to a screen reader.
 */
export function Tooltip({ middle, top, room: { width, height }, value, when }: TooltipProps) {
  const share = (middle / width) * 100;
  return (
    <div className="dash-above" style={{ bottom: height - top + 8 }} aria-hidden="true">
      <p className="dash-tip" style={{ left: middle, transform: `translateX(-${share}%)` }}>
        <b>{value}</b> <span>{when}</span>
      </p>
    </div>
  );
}
