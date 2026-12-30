'use client';
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useState,
} from 'react';

import { now } from '../../api/clock.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import type { Table } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { phoneZone } from '../shop/days.ts';
import { isSettled } from './Problems.tsx';
import type { boothsOf, readDays } from './shop-day.ts';
import { inLine, nextChange, showNow } from './show-now.ts';
import { Dot, useClock } from './ShowNow.tsx';

type Days = ReturnType<typeof readDays>;

interface TodayProps {
  booths: ReturnType<typeof boothsOf>;
  days: Days | undefined;
  /** What the days are from. */
  sold: Asked<unknown>;
  /** The offers below stand there already. */
  isBelowThere: boolean;
  /** Sales that only this phone knows. */
  unsent: number;
  /** Whether this person can see it, or can get the plan that has it. */
  hasProfit: boolean;
  /** The buttons, on a computer. */
  children: ReactNode;
}

/** Where the shop stands, and what it has taken today. */
export function Today(props: TodayProps) {
  const { booths, days, sold, isBelowThere, unsent, hasProfit, children } = props;
  const id = useId();
  const { booth, several } = booths;
  const today = days?.today;
  /** Nobody knows the money yet. Its room is there from the start. */
  const isOpen = !isSettled(sold);
  /** What stood below it before the money came stays where it is, also when there is less to say. */
  const [isRoomKept, keepRoom] = useState(false);
  if (isOpen && isBelowThere && !isRoomKept) keepRoom(true);
  const isNothing = today?.count === 0 && unsent === 0;
  const hasPlace = booth !== undefined || several.length > 0;
  const nothing = 'Nothing sold today';
  /** Without a booth and without the money there is nothing to say about today. */
  const isAny = hasPlace || today !== undefined || isOpen || unsent > 0;
  if (!isAny && !children) return null;
  return (
    <section className="desk-today" {...(isAny ? { 'aria-labelledby': id } : LABEL)}>
      {isAny && (
        <h2 id={id}>
          {several.length > 0
            ? `${several.length} booths today`
            : booth
              ? nameOf(booth)
              : isNothing
                ? nothing
                : 'Today'}
        </h2>
      )}
      {several.length > 0 ? (
        several.map((one) => <ShowRow key={one.id} booth={one} hasNumber />)
      ) : booth ? (
        <ShowRow booth={booth} />
      ) : null}
      {booth?.tableNumber === null && <Button href="/seller/tables">Add your booth number</Button>}
      <div className={isOpen || (isRoomKept && today) ? 'desk-taken room' : 'desk-taken'}>
        {today && today.count > 0 ? (
          <Taken key={today.date} day={today} sold={sold} hasProfit={hasProfit} />
        ) : (
          isNothing && (
            <>
              {hasPlace && <p className="desk-nothing">{nothing}</p>}
              {days?.count === 0 && (
                <p className="muted">
                  When you sell a card in person, tap <span className="keep">Sold at booth.</span>{' '}
                  We take it off your shop.
                </p>
              )}
            </>
          )
        )}
      </div>
      {unsent > 0 && (
        <p className="desk-unsent">
          <Button href="/waiting">
            {unsent} {unsent === 1 ? 'sale' : 'sales'} not sent yet
          </Button>
        </p>
      )}
      {children}
    </section>
  );
}

const LABEL = { 'aria-label': 'Your shop' };
const nameOf = ({ tableNumber }: Table) =>
  tableNumber === null ? 'Your booth' : tableText(tableNumber);

/** Lakeport Card Show, open until 6:00 PM. The words change at the minute when the doors open or close. */
function ShowRow({ booth, hasNumber = false }: { booth: Table; hasNumber?: boolean }) {
  const { show } = booth;
  useClock(nextChange(show, now()));
  const { isOpen, text } = showNow(show, now());
  return (
    <p className="desk-show muted">
      <Dot isOpen={isOpen} />
      <span>
        {hasNumber && `${nameOf(booth)}, `}
        {show.name}, <span className="keep">{inLine(text)}</span>
      </span>
    </p>
  );
}

type Day = NonNullable<Days['today']>;

function Taken({ day, sold, hasProfit }: { day: Day } & Pick<TodayProps, 'sold' | 'hasProfit'>) {
  const [isShown, setShown] = useState(false);
  const text = money(day.revenueCents);
  return (
    <>
      <p className="desk-money" style={{ '--letters': text.length } as CSSProperties}>
        {text}
      </p>
      <div className="desk-sold">
        <p>
          {day.count.toLocaleString('en-US')} {day.count === 1 ? 'card' : 'cards'} sold today
        </p>
        {hasProfit && (
          <Button onTap={() => setShown(!isShown)}>
            <Eye isOpen={isShown} />
            {isShown ? 'Hide profit' : 'Show profit'}
          </Button>
        )}
      </div>
      {isShown && <Profit key={`${day.count} ${day.revenueCents}`} day={day} sold={sold} />}
    </>
  );
}

/**
 * Only after a tap: a buyer often sees the screen too. It is asked for then, and it is gone with the page. It stands beside
 * the money, and a colleague can sell at any moment, so it begins anew with each new sum and shows only what belongs to it.
 */
function Profit({ day: { date, count, revenueCents }, sold }: { day: Day; sold: Asked<unknown> }) {
  const report = useAnswer(
    'GET /v1/seller/pnl',
    { query: { from: date, to: date, timeZone: phoneZone() } },
    { goodFor: 0 },
  );
  const { data, loadedAt } = report;
  /** When this sum was first on the page. */
  const [since] = useState(sold.loadedAt);
  const isSame = data?.sales.count === count && data.sales.revenueCents === revenueCents;
  // The report knows of a sale that the money does not have yet, so the money is asked for again. Once for each report.
  const isAhead = data !== undefined && !isSame && loadedAt > since;
  const askForMoney = useEffectEvent(sold.reload);
  useEffect(() => {
    if (isAhead) askForMoney();
  }, [isAhead, loadedAt]);
  if (data === undefined || (!isSame && !(isAhead && sold.loadedAt >= loadedAt))) {
    return report.error ? (
      <Refused by={report} />
    ) : (
      <p className="desk-profit muted" role="status">
        One moment.
      </p>
    );
  }
  const unknown = data.withoutCost.count;
  return (
    <div className="desk-profit" role="status">
      <p>
        {data.profitCents < 0 ? 'Loss' : 'Profit'} today <b>{money(Math.abs(data.profitCents))}</b>
      </p>
      {unknown > 0 && (
        <p className="muted">
          {unknown === 1 ? '1 card has no cost and is' : `${unknown} cards have no cost and are`}{' '}
          not counted.
        </p>
      )}
    </div>
  );
}

/** Drawn here, because the first page of the app would load what stands in icons.tsx. */
const Eye = ({ isOpen }: { isOpen: boolean }) => (
  <svg className="icon desk-eye" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
    {!isOpen && <path d="M4 4l16 16" />}
  </svg>
);
