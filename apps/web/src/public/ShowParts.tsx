import '../screens/browse/browse.css';
import '../screens/home/show-now.css';
import '../screens/show/show.css';
import type { ComponentProps, ComponentType, MouseEvent, ReactNode, Ref } from 'react';

import type { Show } from '../api/schema.ts';
import { Icon } from '../parts/icons.tsx';
import { inLine, showNow } from '../screens/home/show-now.ts';
import { calendarHref, calendarName } from '../screens/show/calendar.ts';
import { closesIn, daysUntil } from '../screens/show/day.ts';
import { showDay, showDays, showHours } from '../text/times.ts';

// What Show mode says to everybody. The web server draws it before the app is there, and the app draws the same, so nothing
// here has 'use client' (Shell.tsx).

/** A plain link before the app is there, and one of its own steps after that. */
type AnyLink = 'a' | ComponentType<ComponentProps<'a'> & { href: string }>;

interface ShowTitleProps {
  show: Show;
  now: number;
  /** The way to follow it. */
  heart?: ReactNode;
  children?: ReactNode;
}

const Name = ({ show, heart }: Pick<ShowTitleProps, 'show' | 'heart'>) => (
  <div className="show-name">
    <h1 tabIndex={-1}>{show.name}</h1>
    {heart}
  </div>
);

/** The name of a show, and how long it is open today. */
export function ShowTitle({ show, now, heart, children }: ShowTitleProps) {
  const { isOpen, text } = showNow({ ...show, isOn: true }, now);
  const last = closesIn(show, now);
  const isPresent = show.isOn && !show.isCancelled && !show.isOver;
  return (
    <div className="show-head">
      <Name show={show} heart={heart} />
      {isPresent && (
        <p className="show-open" data-nosnippet="">
          <span className={isOpen ? 'show-dot' : 'show-dot ring'} aria-hidden="true" />
          {last === undefined ? <span>{text}</span> : <b>{last}</b>}
        </p>
      )}
      {children}
    </div>
  );
}

/** One that is still to come: its first day in large, and in how many days that is. */
export function NextDay({
  show,
  now,
  heart,
  appUrl,
  onRemind,
}: ShowTitleProps & {
  /** Without a slash at the end. */
  appUrl: string;
  onRemind?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { days, venue, city, region, website } = show;
  const [first, ...others] = days;
  return (
    <section className="show-day">
      <Name show={show} heart={heart} />
      {first && (
        <>
          <p className="show-date">{showDay(first.date)}</p>
          <p className="show-when">
            {daysUntil(show, now)}, {showHours(first)}
          </p>
          {others.map((day) => (
            <p key={day.date} className="show-when">
              {showDay(day.date)}, {showHours(day)}
            </p>
          ))}
        </>
      )}
      <p className="muted">
        {venue}, {city}, {region}
      </p>
      <div className="show-does">
        <a
          className="button main"
          download={calendarName(show)}
          href={calendarHref(show, appUrl, now)}
          onClick={onRemind}
        >
          <span>Remind me</span>
        </a>
        {website !== null && (
          <a className="button quiet" href={website} target="_blank" rel="noopener noreferrer">
            <span>Page of the show</span>
          </a>
        )}
      </div>
    </section>
  );
}

interface ListProps {
  shows: readonly Show[];
  now: number;
  a?: AnyLink;
}

/** Several are on, and nobody has said yet at which one they are. */
export function WhichShow({
  shows,
  now,
  a: A = 'a',
  onChoose,
}: ListProps & { onChoose?: (showId: string) => void }) {
  return (
    <div className="show-which">
      <h1 tabIndex={-1}>Which show are you at?</h1>
      <ul>
        {shows.map((show) => (
          <li key={show.id}>
            <A
              href={`/shows/${show.id}`}
              onClick={
                onChoose &&
                ((event: MouseEvent) => {
                  // A new tab opens the page of that show.
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                  event.preventDefault();
                  onChoose(show.id);
                })
              }
            >
              <span>
                <b>{show.name}</b>
                <span className="muted">
                  {show.city}, {inLine(showNow(show, now).text)}
                </span>
              </span>
              <Icon name="forward" />
            </A>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** All others, each in one line with its day. */
export const ShowRows = ({ shows, now, a: A = 'a' }: ListProps) => (
  <ul className="show-rows">
    {shows.map((show) => (
      <li key={show.id}>
        <A href={`/shows/${show.id}`}>
          <span>
            <b>{show.name}</b>
            <span className="muted">
              {show.city}, {show.region}
            </span>
          </span>
          <span className="muted">
            {show.isCancelled
              ? 'Cancelled'
              : show.isOn
                ? showNow(show, now).text
                : showDays(show.days)}
          </span>
        </A>
      </li>
    ))}
  </ul>
);

/** Whoever has no account has no list. `next`: this page, for after the sign-in. */
export const NoList = ({ next, a: A = 'a' }: { next: string; a?: AnyLink }) => (
  <p className="show-line-below">
    <span>Looking for a card here?</span>{' '}
    <A href={`/sign-in?next=${encodeURIComponent(next)}`}>Sign in to make your list</A>
  </p>
);

/** What the field of the dock says, and that of a computer. */
export const FIND_HERE = {
  label: 'Find a booth, shop or card',
  placeholder: 'Booth, shop or card',
};

/**
 * What one does at a show stands at the thumb and stays there: the field for the number of a booth, and below it the two
 * scanners. Only on a phone. `children`: the field.
 */
export function Dock({
  showId,
  a: A = 'a',
  isTyping = false,
  ref,
  children,
}: {
  showId: string;
  a?: AnyLink;
  isTyping?: boolean;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <section
      ref={ref}
      className={isTyping ? 'show-dock typing' : 'show-dock'}
      aria-label="Find a booth, scan a slab or a sign"
    >
      <div className="show-field">{children}</div>
      {!isTyping && (
        <div className="show-scans">
          <A className="button second" href="/look-up">
            <Icon name="scan" />
            <span>Look up a slab</span>
          </A>
          <A className="button second" href={`/shows/${showId}/scan`}>
            <Icon name="qr" />
            <span>Scan a booth</span>
          </A>
        </div>
      )}
    </section>
  );
}
/** The field in it, by this id. What somebody types before the app is there goes on in the app. */
export const BOOTH_FIELD = 'find-booth';
/** And the search of a phone on the page of a show that is still to come. */
export const CARD_FIELD = 'find-cards-here';
