'use client';
import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { type Item, type Table, useCopy } from '../../offline/copy.ts';
import { Choice, Switch } from '../../parts/Choice.tsx';
import { Note } from '../../parts/Note.tsx';
import { usePayments, useSettings, useShop } from '../../person.tsx';
import { tableText } from '../../text/place.ts';
import { showDay, dateIn } from '../../text/times.ts';
import { placesOf } from '../stock/stock.ts';

type Visibility = Item['visibility'];

interface WhoCanSeeProps {
  /** Of the shop that has the card. */
  sellerId: string;
  value: Visibility;
  onValue: (value: Visibility) => void;
  ships: boolean;
  onShips: (ships: boolean) => void;
  /** Everybody also sees it in a collection, whatever is chosen here: the words for whose that is. */
  shownIn?: string | undefined;
  /** Has somebody else changed it meanwhile? */
  now?: string | undefined;
}

export const SEEN_BY: Record<Visibility, string> = {
  live: 'Everyone, for sale now',
  next_show: 'At my next show',
  teaser: 'Coming soon',
  private: 'Only my shop',
};
/** The last one, for a card that everybody sees in a collection. */
export const NOT_FOR_SALE = 'Not for sale';

/** The tables of a shop. The phone has only those of the shop that somebody has chosen. Undefined: not known yet. */
function useTables(sellerId: string): readonly Table[] | undefined {
  const copy = useCopy();
  const isChosen = useShop()?.sellerId === sellerId;
  const asked = useAnswer('GET /v1/seller/booths', isChosen ? 'skip' : { query: { sellerId } });
  if (!isChosen) return asked.data?.booths;
  return copy.loadedAt === 0 ? undefined : copy.tables;
}

/** Who can see the card, and where buyers find it then. */
export function WhoCanSee({
  sellerId,
  value,
  onValue,
  ships,
  onShips,
  shownIn,
  now: changed,
}: WhoCanSeeProps) {
  const payments = usePayments();
  const known = useTables(sellerId);
  const tables = known ?? [];
  const at = now();
  const { present } = placesOf(tables, at);
  const placeOf = (showId: string) => {
    const table = tables.find(({ show }) => show.id === showId);
    if (table === undefined) return undefined;
    const { name, timeZone, startsAt } = table.show;
    const number = table.tableNumber ? `${tableText(table.tableNumber)} at ` : 'At ';
    const isOn = Date.parse(startsAt) <= at;
    return `${number}${name}${isOn ? '' : `, ${showDay(dateIn(timeZone, startsAt))}`}`;
  };
  const next = tables
    .filter(
      ({ status, show }) =>
        status !== 'refused' && !show.isCancelled && Date.parse(show.endsAt) > at,
    )
    .toSorted((a, b) => (a.show.startsAt < b.show.startsAt ? -1 : 1))[0];
  return (
    <div className="stack tight">
      <Choice
        legend="Who can see it?"
        value={value}
        onValue={onValue}
        options={[
          {
            value: 'live',
            label: SEEN_BY.live,
            hint: (present && placeOf(present.id)) ?? 'Buyers find it under All cards',
          },
          {
            value: 'next_show',
            label: SEEN_BY.next_show,
            hint: (next && placeOf(next.show.id)) ?? 'Everyone sees it, with your next table',
          },
          { value: 'teaser', label: SEEN_BY.teaser, hint: 'Everyone sees it, without a price' },
          shownIn === undefined
            ? { value: 'private', label: SEEN_BY.private, hint: 'You can change this at any time' }
            : {
                value: 'private',
                label: NOT_FOR_SALE,
                hint: `Everyone still sees it in ${shownIn}`,
              },
        ]}
      />
      {changed !== undefined && <p className="now">Now: {changed}</p>}
      {value === 'next_show' && known !== undefined && next === undefined && (
        <Note
          kind="info"
          text="You have no table at a show that is still to come. Buyers read “Next show, date not known yet”."
          action={{ label: 'Add my table', href: '/seller/tables' }}
        />
      )}
      {payments && (
        <Switch
          label="Also sell it online"
          hint="You ship it. It needs a photo of the front."
          isOn={ships}
          onChange={onShips}
        />
      )}
      <p className="muted">At the table the buyer pays you directly. There is no fee.</p>
      {payments && ships && <OnlineFee />}
    </div>
  );
}

/** The rule in words. The app does not work out money. */
function OnlineFee() {
  const plan = useSettings()?.plans.find((one) => one.plan === 'free');
  if (plan === undefined) return null;
  return (
    <p className="muted">
      Online on the free plan: {plan.appFeeBps / 100}% of the price, or what the card payment costs
      when that is more.
    </p>
  );
}
