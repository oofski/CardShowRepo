'use client';
import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { Icon } from '../../parts/icons.tsx';
import { usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { placeText, tableText } from '../../text/place.ts';
import { dateIn, showDay } from '../../text/times.ts';
import { isOn } from './card-state.ts';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Booth = Listing['booths'][number];

export const NOT_CONFIRMED = 'The seller says so. The show has not confirmed it.';

/** Dallas Card Show, until Mon, Dec 28 */
function whenText({ show }: Booth): string {
  const [first, last] = [show.startsAt, show.endsAt].map((time) =>
    showDay(dateIn(show.timeZone, time)),
  );
  if (isOn({ show })) return `${show.name}, until ${last}`;
  return `${show.name}, ${first === last ? first : `${first} to ${last}`}`;
}

export function TableLink({ booth }: { booth: Booth }) {
  const { id, tableNumber, isConfirmed } = booth;
  return (
    <Link className="place" href={`/booths/${id}`}>
      <Icon name="pin" />
      <span>
        <b>{tableNumber === null ? 'Booth not known yet' : tableText(tableNumber)}</b>
        <span className="muted">{whenText(booth)}</span>
        {!isConfirmed && <span className="muted">{NOT_CONFIRMED}</span>}
      </span>
    </Link>
  );
}

/** Where somebody finds the card, with the way to each table. */
export function Place({ listing }: { listing: Listing }) {
  const payments = usePayments();
  const { booths, visibility, ships } = listing;
  const isSent = ships && payments;
  const isSomewhere = booths.length === 0 && !isSent;
  const isUnclear = isSomewhere || (visibility === 'next_show' && booths.length > 1);
  return (
    <section className="panel stack">
      {isUnclear && (
        <p className="place">
          <Icon name="pin" />
          <b>{placeText(listing, now(), payments)}</b>
        </p>
      )}
      {booths.map((booth) => (
        <TableLink key={booth.id} booth={booth} />
      ))}
      {isSent && (
        <p className="place">
          <Icon name="box" />
          <span>
            <b>Ships</b>
            <span className="muted">No returns unless damaged or fake.</span>
          </span>
        </p>
      )}
    </section>
  );
}
