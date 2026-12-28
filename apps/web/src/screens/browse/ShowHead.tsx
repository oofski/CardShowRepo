'use client';
import { now } from '../../api/clock.ts';
import { Icon } from '../../parts/icons.tsx';
import { Note } from '../../parts/Note.tsx';
import { openText, showDay, showHours } from '../../text/times.ts';
import type { Show } from './the-show.ts';

/** When and where a show is. Its days and hours are on its own clock, and that is what stands on its door. */
export function ShowHead({ show }: { show: Show }) {
  const { days, venue, city, region, website, isCancelled, isOver, timeZone } = show;
  const isElsewhere = Intl.DateTimeFormat().resolvedOptions().timeZone !== timeZone;
  const open = openText(show, now());
  return (
    <div className="stack tight">
      {isCancelled ? (
        <Note kind="warn" text="This show is cancelled." />
      ) : isOver ? (
        <Note kind="info" text="This show is over." />
      ) : (
        <p className="place">
          <Icon name="clock" />
          <span>
            <b>{open}</b>
            {days.length > 1 &&
              days.map((day) => (
                <span key={day.date} className="muted">
                  {showDay(day.date)}, {showHours(day)}
                </span>
              ))}
            {isElsewhere && <span className="muted">Times are those of {city}.</span>}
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
