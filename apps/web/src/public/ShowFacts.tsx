import type { Answer } from '../api/call.ts';
import { Icon } from '../parts/icons.tsx';
import { openText, showDay, showHours } from '../text/times.ts';

/**
 * When and where a show is. Its days and hours are on its own clock, and that is what stands on its door. The web server
 * draws it too, and does not know the clock of the phone. So it says the same to everybody.
 */
export function ShowFacts({ show, now }: { show: Answer<'GET /v1/shows/{showId}'>; now: number }) {
  const { days, venue, city, region, website, isCancelled, isOver } = show;
  return (
    <div className="stack tight">
      {isCancelled || isOver ? (
        // As <Note>, which would bring its button along (Shell.tsx).
        <div className={`note ${isCancelled ? 'warn' : 'info'}`} role="status">
          <Icon name={isCancelled ? 'warning' : 'info'} />
          <p>{isCancelled ? 'This show is cancelled.' : 'This show is over.'}</p>
        </div>
      ) : (
        <p className="place">
          <Icon name="clock" />
          <span>
            <b>{openText(show, now)}</b>
            {days.length > 1 &&
              days.map((day) => (
                <span key={day.date} className="muted">
                  {showDay(day.date)}, {showHours(day)}
                </span>
              ))}
            <span className="muted">Times are those of {city}.</span>
          </span>
        </p>
      )}
      <p className="place">
        <Icon name="pin" />
        <span>
          <b>{venue}</b>
          <span className="muted">
            {city}, {region}
          </span>
        </span>
      </p>
      {website !== null && (
        <a className="out" href={website} target="_blank" rel="noopener noreferrer">
          Page of the show
        </a>
      )}
    </div>
  );
}
