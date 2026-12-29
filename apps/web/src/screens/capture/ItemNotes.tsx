'use client';
import { now } from '../../api/clock.ts';
import { type Item, useCopy } from '../../offline/copy.ts';
import type { SaleEntry } from '../../offline/entries.ts';
import { Note } from '../../parts/Note.tsx';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { REASONS } from '../people/notice-texts.ts';
import { isHolding } from '../stock/stock.ts';

const FLAGS: Record<Item['flags'][number], string> = {
  duplicate_cert: 'This number is also on another card here. Compare the label.',
  cert_not_found: 'The grader does not know this number.',
  cert_inactive: 'The grader has withdrawn this number.',
  grade_differs: 'The grader has another grade for it.',
  photo_differs: 'A photo shows another number.',
};

/** What somebody has to know before they change the card. `sale`: it is sold, and this phone has not sent that yet. */
export function ItemNotes({
  item,
  sale,
  isOwner,
  isCollector = false,
}: {
  item: Item;
  sale: SaleEntry | undefined;
  isOwner: boolean;
  /** It is in the collection of somebody without a shop. */
  isCollector?: boolean;
}) {
  const { holds } = useCopy();
  const { id, removal, saleState, flags, handedOverOfferId } = item;
  const rest = isOwner ? 'Only your cost can be changed now.' : 'It cannot be changed now.';
  const hold = holds.find((one) => one.itemId === id && isHolding(one, now()));
  return (
    <>
      {removal && (
        <Note
          kind="bad"
          text={
            <>
              We have taken this card down, and only {isCollector ? 'you see' : 'your shop sees'}{' '}
              it. {REASONS[removal.reason]}
              {removal.note !== '' && <span className="as-written"> {removal.note}</span>}
            </>
          }
          {...(removal.canAnswer && {
            action: { label: 'Answer us', href: '/account/notices' },
          })}
        />
      )}
      {sale && (
        <Note
          kind="info"
          text={`You have sold it for ${money(sale.body.priceCents)}. That is not sent yet.`}
          action={{ label: 'See what waits', href: '/waiting' }}
        />
      )}
      {!sale && saleState === 'reserved' && (
        <Note
          kind="info"
          text={
            hold
              ? `On hold for ${hold.other.displayName} (@${hold.other.handle})${hold.hold?.expiresAt ? ` until ${timeText(hold.hold.expiresAt, now())}` : ''}. ${rest}`
              : `Somebody has it on hold. ${rest}`
          }
          action={
            hold
              ? { label: 'See the offer', href: `/deals/offers/${hold.id}` }
              : { label: 'See my deals', href: '/deals' }
          }
        />
      )}
      {!sale && saleState !== 'reserved' && saleState !== 'available' && (
        <Note
          kind="info"
          text={`This card ${handedOverOfferId ? 'was handed over after an offer' : 'is sold'}. ${rest}`}
          action={
            handedOverOfferId // there is no sale of it
              ? { label: 'See the offer', href: `/deals/offers/${handedOverOfferId}` }
              : { label: 'My sales', href: '/deals?tab=sales' }
          }
        />
      )}
      {flags.map((flag) => (
        <Note key={flag} kind="warn" text={FLAGS[flag]} />
      ))}
    </>
  );
}
