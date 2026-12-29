'use client';
import './admin.css';

import type { AdminItem, AdminRating, SameCertificate } from '../../api/schema.ts';
import { CardBadges } from '../../parts/Badge.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { askingPrice } from '../../parts/Price.tsx';
import { usePayments } from '../../person.tsx';
import { cardName } from '../../text/card-name.ts';
import { priceText } from '../../text/money.ts';
import { dayText } from '../../text/times.ts';
import { REASON_NAMES, SALE_STATES, SEEN_BY, FLAGS } from './words.ts';

interface AboutItemProps {
  item: Omit<AdminItem, 'sameCert'>;
  sameCert: readonly SameCertificate[];
  /** The links of the photos are too old. */
  onBroken: () => void;
}

/** A card of a seller, as everyone sees it or has seen it. What nobody could see stays private for us too. */
export function AboutItem({ item, sameCert, onBroken }: AboutItemProps) {
  const payments = usePayments();
  const { title, removal, photos, flags, slab, serial, visibility, saleState, priceCents } = item;
  const { line1, line2, line3, spoken } = cardName(item);
  const seenBy =
    item.isInCollection && visibility === 'private'
      ? 'Everyone, in the collection of its owner'
      : SEEN_BY[visibility];
  const hasPrice = visibility === 'live' || visibility === 'next_show';
  const facts = [
    ['Number of the slab', slab?.certNumber],
    ['Serial number', serial],
    ['Price', hasPrice && priceText(askingPrice(priceCents))],
    ['Who can see it', seenBy],
    ['Sale', SALE_STATES[saleState]],
    ['Ships', payments && (item.ships ? 'Yes' : 'No')],
    ['First shown', item.firstListedAt && dayText(item.firstListedAt)],
    ['Reports so far', String(item.earlierReports)],
    // To find it in the database.
    ['Number of the sale', item.saleId],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));
  return (
    <>
      <section className="panel stack">
        {title === null ? (
          <p>
            The seller has made it private, so nobody sees what it is. What people saw stands in the
            reports.
          </p>
        ) : (
          <div>
            <CardBadges of={item} />
            <h2>{line1}</h2>
            <p className="muted">{[line2, line3].filter(Boolean).join(' · ')}</p>
          </div>
        )}
        {photos.length > 0 && <Photos name={spoken} photos={photos} onBroken={onBroken} />}
        {removal && <Taken removal={removal} />}
        {flags.map((flag) => (
          <Note key={flag} kind="warn" text={FLAGS[flag]} />
        ))}
        <dl className="facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      {sameCert.length > 0 && (
        <section className="stack tight">
          <h2>The same number is also here</h2>
          <ul className="rows">
            {sameCert.map(({ id, title: other, seller, firstListedAt }) => (
              <CardRow key={id} item={other ?? 'A private card'} href={`/admin/items/${id}`}>
                <span className="muted">
                  {seller.displayName} @{seller.handle}
                  {firstListedAt && `, first shown ${dayText(firstListedAt)}`}
                </span>
              </CardRow>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Why something is down, and what the person has read. */
export function Taken({
  removal: { reason, note, at },
}: {
  removal: NonNullable<AdminRating['removal']>;
}) {
  return (
    <div className="admin-preview">
      <p>
        <b>Taken down on {dayText(at)}: </b>
        {REASON_NAMES[reason]}
      </p>
      <p className="admin-typed">{note}</p>
    </div>
  );
}
