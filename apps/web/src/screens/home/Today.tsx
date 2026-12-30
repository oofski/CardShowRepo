'use client';
import { type CSSProperties, type ReactNode, useId, useState } from 'react';

import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import type { Table } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { phoneZone } from '../shop/days.ts';
import type { boothsOf, readDays } from './shop-day.ts';
import { inLine, nextChange, showNow } from './show-now.ts';
import { Dot, useClock } from './ShowNow.tsx';

type Days = ReturnType<typeof readDays>;

interface TodayProps {
  booths: ReturnType<typeof boothsOf>;
  days: Days | undefined;
  /** Nobody knows the money yet. Its room is there from the start. */
  isOpen: boolean;
  /** Sales that only this phone knows. */
  unsent: number;
  isOwner: boolean;
  /** The buttons, on a computer. */
  children: ReactNode;
}

/** Where the shop stands, and what it has taken today. */
export function Today({ booths, days, isOpen, unsent, isOwner, children }: TodayProps) {
  const id = useId();
  const { booth, several } = booths;
  const today = days?.today;
  const isNothing = today?.count === 0 && unsent === 0;
  const hasPlace = booth !== undefined || several.length > 0;
  const nothing = 'Nothing sold today';
  return (
    <section className="desk-today" aria-labelledby={id}>
      <h2 id={id}>
        {several.length > 0
          ? `${several.length} booths today`
          : booth
            ? nameOf(booth)
            : isNothing
              ? nothing
              : 'Today'}
      </h2>
      {several.length > 0 ? (
        several.map((one) => <ShowRow key={one.id} booth={one} hasNumber />)
      ) : booth ? (
        <ShowRow booth={booth} />
      ) : null}
      {booth?.tableNumber === null && <Button href="/seller/tables">Add your booth number</Button>}
      {today && today.count > 0 ? (
        <Taken key={today.date} day={today} isOwner={isOwner} />
      ) : (
        <>
          {isNothing && hasPlace && <p className="desk-nothing">{nothing}</p>}
          {isNothing && days?.count === 0 && (
            <p className="muted">
              When you sell a card in person, tap <span className="keep">Sold at booth.</span> We
              take it off your shop.
            </p>
          )}
          {isOpen && <div className="desk-room" />}
        </>
      )}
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

function Taken({ day, isOwner }: { day: NonNullable<Days['today']>; isOwner: boolean }) {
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
        {isOwner && (
          <Button onTap={() => setShown(!isShown)}>
            <Eye isOpen={isShown} />
            {isShown ? 'Hide profit' : 'Show profit'}
          </Button>
        )}
      </div>
      {isShown && <Profit date={day.date} />}
    </>
  );
}

/** Only after a tap: a buyer often sees the screen too. It is asked for then, and it is gone with the page. */
function Profit({ date }: { date: string }) {
  const report = useAnswer('GET /v1/seller/pnl', {
    query: { from: date, to: date, timeZone: phoneZone() },
  });
  const { data } = report;
  if (data === undefined) {
    return report.error ? (
      <Refused by={report} />
    ) : (
      <p className="muted" role="status">
        One moment.
      </p>
    );
  }
  const { count } = data.withoutCost;
  return (
    <div className="desk-profit" role="status">
      <p>
        {data.profitCents < 0 ? 'Loss' : 'Profit'} today <b>{money(Math.abs(data.profitCents))}</b>
      </p>
      {count > 0 && (
        <p className="muted">
          {count === 1 ? '1 card has no cost and is' : `${count} cards have no cost and are`} not
          counted.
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
