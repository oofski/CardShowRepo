import type { ReactNode } from 'react';

import type { Answer } from '../api/call.ts';
import { Button } from '../parts/Button.tsx';
import { CardRow } from '../parts/CardRow.tsx';
import { Empty } from '../parts/Empty.tsx';
import { Loading } from '../parts/Loaded.tsx';
import { countText } from '../screens/browse/filters.ts';
import { openText, showDay, showDays, showHours } from '../text/times.ts';
import { ShowFacts } from './ShowFacts.tsx';

export type Show = Answer<'GET /v1/shows/{showId}'>;

const RANGE = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
/** Jan 3 to 4, 2026. With the year, because the title of a page stays somewhere for long. */
function daysAndYear(days: Show['days']): string {
  const [first, last] = [days[0], days.at(-1)].map((day) => Date.parse(`${day?.date}T00:00Z`));
  return RANGE.formatRange(first ?? 0, last ?? 0).replace(/\s*–\s*/, ' to ');
}

export function descriptionOf(show: Show) {
  const { id, name, venue, city, region, days, isCancelled, isOver } = show;
  const hours = days.map((day) => `${showDay(day.date)}, ${showHours(day)}.`).join(' ');
  return {
    path: `/shows/${id}`,
    title: `${name}, ${city}, ${region}, ${daysAndYear(days)}`,
    description: isCancelled
      ? 'This show is cancelled.'
      : isOver
        ? 'This show is over.'
        : `${venue}, ${city}, ${region}. ${hours} See which cards are there before you go.`,
    isIndexed: !isOver,
  };
}

interface ShowPageProps {
  show: Show;
  /** What the API lists, this one included. */
  shows: readonly Show[];
  now: number;
  /** The name of the show, where it is not the title of the page. */
  children?: ReactNode;
}

/**
 * As screens/browse/booths.tsx shows it to a stranger. Who is there comes with the app: a page that search engines keep
 * says how many sellers there are, and never who.
 */
export function ShowPage({ show, shows, now, children }: ShowPageProps) {
  const others = shows.filter(({ id }) => id !== show.id);
  const isClosed = show.isOver || show.isCancelled;
  return (
    <div className="stack">
      {children}
      <section className="panel stack">
        <ShowFacts show={show} now={now} />
        {!isClosed && (
          <Button kind="main" href={`/cards?showId=${show.id}`}>
            Open its cards
          </Button>
        )}
      </section>
      {!isClosed && (
        <section className="stack tight">
          <h2>Sellers who use this app</h2>
          {show.boothCount === 0 ? (
            <Empty text="No seller has added a table yet." />
          ) : (
            <>
              <p className="muted">
                {countText({ count: show.boothCount, isMore: false }, ['table', 'tables'])}
              </p>
              <Loading />
            </>
          )}
        </section>
      )}
      {others.length > 0 && (
        <section className="stack tight">
          <h2>Other shows</h2>
          <ul className="rows">
            {others.map((other) => (
              <CardRow key={other.id} item={other.name} href={`/shows/${other.id}`}>
                <span className="muted">
                  {other.city}, {other.region} · {showDays(other.days)}
                </span>
                <span>{other.isCancelled ? 'Cancelled' : other.isOn && openText(other, now)}</span>
              </CardRow>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
