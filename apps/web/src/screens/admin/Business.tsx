'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Link } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { showDays } from '../../text/times.ts';
import { calendarDay, phoneZone } from '../shop/days.ts';
import { BarChart } from './BarChart.tsx';
import {
  changeText,
  countText,
  type Days,
  dollarText,
  shortDollars,
  shortText,
} from './numbers.ts';

type Numbers = Answer<'GET /v1/admin/business'>;
type Name = keyof Numbers['period'];

/** What happened in some days, compared with as many days before, and what is there now. */
export function Business({ days: wanted }: { days: Days }) {
  const query = { days: wanted, zone: phoneZone() };
  const asked = useAnswer('GET /v1/admin/business', { query });
  // The numbers of other days stay until the new ones are here, so that the page does not jump.
  const [last, setLast] = useState({ data: asked.data, days: wanted });
  const isNew = asked.data !== last.data || wanted !== last.days;
  if (asked.data !== undefined && isNew) setLast({ data: asked.data, days: wanted });
  const isWaiting = asked.data === undefined && asked.error === null && last.data !== undefined;
  const days = isWaiting ? last.days : wanted;
  return (
    <Loaded by={isWaiting ? { ...asked, data: last.data } : asked} shapes="page">
      {(numbers) => (
        <div className={isWaiting ? 'dash-parts dash-waits' : 'dash-parts'} aria-busy={isWaiting}>
          <div className="stack tight">
            <p className="muted">{calendarDay(numbers.from)} to today</p>
            <Period numbers={numbers} days={days} />
          </div>
          <Now now={numbers.now} />
          <Charts slots={numbers.slots} days={days} />
          <div className="dash-two dash-headed">
            <TopShops shops={numbers.topShops} days={days} />
            <NextShow show={numbers.show} />
          </div>
        </div>
      )}
    </Loaded>
  );
}

/** The lists of whom a number counts. */
const LISTS: Record<string, string> = {
  'New people': '/admin/people',
  People: '/admin/people',
  Waitlist: '/admin/waitlist',
};
function TileName({ label }: { label: string }) {
  const href = LISTS[label];
  return <dt>{href === undefined ? label : <Link href={href}>{label}</Link>}</dt>;
}

const NAMES: { name: Name; label: string }[] = [
  { name: 'newPeople', label: 'New people' },
  { name: 'newShops', label: 'New shops' },
  { name: 'listed', label: 'Cards put up for sale' },
  { name: 'offers', label: 'Offers made' },
  { name: 'sales', label: 'Sales' },
  { name: 'salesCents', label: 'Value of the sales' },
];

function Period({ numbers: { period, before }, days }: { numbers: Numbers; days: Days }) {
  return (
    <dl className="dash-tiles">
      {NAMES.map(({ name, label }) => {
        const [now, then] = [period[name], before[name]];
        const isMoney = name === 'salesCents';
        const textOf = isMoney ? dollarText : countText;
        return (
          <div key={name}>
            <TileName label={label} />
            <dd className="dash-number">{textOf(now)}</dd>
            <dd className="dash-change">
              {now !== then && <span aria-hidden="true">{now > then ? '↑' : '↓'} </span>}
              {changeText(now, then, { days, textOf, isMoney })}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Now({ now: { forSale, people, shops, waitlist } }: { now: Numbers['now'] }) {
  const { count, askCents, withoutPrice } = forSale;
  const ask = `They ask ${dollarText(askCents)} together`;
  const facts = [
    {
      label: 'Cards for sale',
      count,
      more:
        count === 0
          ? undefined
          : withoutPrice === 0
            ? ask
            : `${ask}, ${countText(withoutPrice)} without a price`,
    },
    { label: 'People', count: people, more: 'with an account' },
    { label: 'Shops', count: shops },
    { label: 'Waitlist', count: waitlist, more: 'want to hear when we open' },
  ];
  return (
    <section className="stack tight">
      <h3>Right now</h3>
      <dl className="dash-tiles dash-now">
        {facts.map((fact) => (
          <div key={fact.label}>
            <TileName label={fact.label} />
            <dd className="dash-number">{countText(fact.count)}</dd>
            {fact.more && <dd className="dash-change">{fact.more}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

const CHARTS = [
  { name: 'newPeople', title: 'New people' },
  { name: 'listed', title: 'Cards put up for sale' },
  { name: 'offers', title: 'Offers made' },
  { name: 'salesCents', title: 'Value of the sales' },
] as const;

function Charts({ slots, days }: { slots: Numbers['slots']; days: Days }) {
  return (
    <div className="dash-two">
      {CHARTS.map(({ name, title }) => {
        const isMoney = name === 'salesCents';
        return (
          <BarChart
            key={name}
            title={title}
            every={days === '90' ? 'week' : 'day'}
            slots={slots.map((slot) => ({ from: slot.from, to: slot.to, value: slot[name] }))}
            textOf={isMoney ? money : countText}
            shortOf={isMoney ? shortDollars : shortText}
            unit={isMoney ? 100 : 1}
          />
        );
      })}
    </div>
  );
}

function TopShops({ shops, days }: { shops: Numbers['topShops']; days: Days }) {
  return (
    <section className="stack tight">
      <h3>Shops with the most sales</h3>
      {shops.length === 0 ? (
        <p className="panel muted">Nobody has sold anything in these {days} days.</p>
      ) : (
        <ul className="rows">
          {shops.map(({ handle, displayName, sales, salesCents }) => (
            <CardRow
              key={handle}
              item={displayName}
              href={`/admin/people/${handle}`}
              end={<b className="dash-sum">{dollarText(salesCents)}</b>}
            >
              <span className="muted">
                {countText(sales)} {sales === 1 ? 'sale' : 'sales'}
              </span>
            </CardRow>
          ))}
        </ul>
      )}
    </section>
  );
}

function NextShow({ show }: { show: Numbers['show'] }) {
  return (
    <section className="stack tight">
      <h3>{show?.isOn ? 'On now' : 'The next show'}</h3>
      {show === null ? (
        <p className="panel muted">None is planned.</p>
      ) : (
        <ul className="rows">
          <CardRow
            item={show.name}
            href={`/shows/${show.id}/manage`}
            end={
              <b className="dash-sum">
                {countText(show.boothCount)} {show.boothCount === 1 ? 'booth' : 'booths'}
              </b>
            }
          >
            <span className="muted">
              {show.city}, {show.region} · {showDays(show.days)}
            </span>
          </CardRow>
        </ul>
      )}
    </section>
  );
}
