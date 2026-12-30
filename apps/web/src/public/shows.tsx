import type { Show } from '../api/schema.ts';
import { LookUpWords } from '../parts/FindCards.tsx';
import { Icon } from '../parts/icons.tsx';
import { showDay, showHours } from '../text/times.ts';
import { StillHeart } from './Shell.tsx';
import { ShowFacts } from './ShowFacts.tsx';
import {
  BOOTH_FIELD,
  CARD_FIELD,
  Dock,
  NextDay,
  NoList,
  ShowRows,
  ShowTitle,
  WhichShow,
} from './ShowParts.tsx';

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
  /** Where people find us, for the calendar. */
  appUrl: string;
  /** The address of this page. */
  path: string;
}

/**
 * As screens/show/show.tsx shows it to a stranger. Who is there comes with the app: a page that search engines keep never
 * says who sells.
 */
export function ShowPage({ show, shows, now, appUrl, path }: ShowPageProps) {
  const { id, isOn, isOver, isCancelled, boothCount } = show;
  const others = shows.filter((other) => other.id !== id);
  const isClosed = isOver || isCancelled;
  const isPresent = isOn && !isClosed;
  const heart = <StillHeart isInTop />;
  const isAfter = others.every(({ startsAt }) => startsAt >= show.startsAt);
  return (
    <div className={`show ${isPresent ? 'on plain' : isClosed ? 'closed' : 'coming'}`}>
      {!isPresent && <CardSearch />}
      {isPresent || isClosed ? (
        <ShowTitle show={show} now={now} heart={heart}>
          {isClosed && <ShowFacts show={show} now={now} />}
        </ShowTitle>
      ) : (
        <NextDay show={show} now={now} heart={heart} appUrl={appUrl} />
      )}
      {!isClosed && (
        <section className="show-all" data-nosnippet="">
          <div className="show-part">
            <h2>{isPresent ? 'All booths' : 'Who’s coming'}</h2>
            {boothCount > 0 && (
              <a className="button quiet" href={`/cards?showId=${id}`}>
                <span>See all cards</span>
              </a>
            )}
          </div>
          {boothCount === 0 ? (
            <p className="muted">No seller has added a booth yet.</p>
          ) : (
            // The room for them, or the shows below would jump.
            <div className="shapes stack" aria-hidden="true">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="shape rows" />
              ))}
            </div>
          )}
        </section>
      )}
      {!isClosed && <NoList next={path} />}
      {isPresent && (
        <section className="show-facts">
          <h2>When and where</h2>
          <ShowFacts show={show} now={now} />
        </section>
      )}
      {others.length > 0 && (
        <section className="show-others">
          <h2>{isAfter && !isOver ? 'After that' : 'Other shows'}</h2>
          <ShowRows shows={others} now={now} />
        </section>
      )}
      {isPresent && (
        <Dock showId={id}>
          <div className="search">
            <Icon name="search" />
            {/* The app takes over what is typed here, see show.tsx. */}
            <input
              id={BOOTH_FIELD}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Booth number"
              placeholder="Booth number"
            />
            <span className="show-letters">Shop or card</span>
          </div>
        </Dock>
      )}
    </div>
  );
}

/** Several are on. The web server does not know at which one somebody is. */
export function SeveralShows({ shows, now }: { shows: readonly Show[]; now: number }) {
  const on = shows.filter(({ isOn, isCancelled }) => isOn && !isCancelled);
  const rest = shows.filter((show) => !on.includes(show));
  return (
    <div className="show">
      <CardSearch />
      <WhichShow shows={on} now={now} />
      {rest.length > 0 && (
        <section className="show-others">
          <h2>After that</h2>
          <ShowRows shows={rest} now={now} />
        </section>
      )}
    </div>
  );
}

/** Of a phone. A computer has it above the page. */
const CardSearch = () => (
  <form className="search only-narrow" role="search" action="/cards">
    <Icon name="search" />
    <input
      id={CARD_FIELD}
      type="search"
      name="q"
      autoComplete="off"
      aria-label="Search cards"
      placeholder="Player, set or number"
    />
    <a className="look-up" href="/look-up">
      <LookUpWords />
    </a>
  </form>
);
