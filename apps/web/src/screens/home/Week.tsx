'use client';
import { type CSSProperties, useId } from 'react';

import { money } from '../../text/money.ts';
import { type readDays, shareOf } from './shop-day.ts';

/** The last 7 days. A day without a sale has nothing in its place, and only today says its amount in words. */
export function Week({ days: { days, sumCents } }: { days: ReturnType<typeof readDays> }) {
  const id = useId();
  const most = Math.max(...days.map(({ revenueCents }) => revenueCents));
  return (
    <section className="desk-week" aria-labelledby={id}>
      <h2 id={id}>Last 7 days</h2>
      <p className="desk-sum">{money(sumCents)}</p>
      <ol>
        {days.map(({ date, name, count, revenueCents }) => {
          const isToday = name === 'Today';
          const says = count === 0 ? 'nothing' : money(revenueCents);
          const share = { '--share': shareOf(revenueCents, most) } as CSSProperties;
          return (
            <li key={date} className={isToday ? 'desk-day today' : 'desk-day'}>
              <span className="desk-column">
                <span className={isToday && count > 0 ? undefined : 'sr'}>{says}</span>
                {count > 0 && <i style={share} />}
              </span>
              <span className="desk-weekday">{name}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
