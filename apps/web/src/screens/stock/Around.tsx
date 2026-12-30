'use client';
import { useAnswer } from '../../api/use-answer.ts';
import type { Copy } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Note } from '../../parts/Note.tsx';
import { usePayments, useShop } from '../../person.tsx';
import { timeText } from '../../text/times.ts';
import { type Filter, FILTERS, fits, type Line } from './stock.ts';

// What stands around the list of the inventory.

/** Only those that find something, with how many. */
export function Filters({
  lines,
  filter,
  onFilter,
}: {
  lines: readonly Line[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  const chips = FILTERS.map(({ name, label }) => ({
    name,
    label,
    count: lines.filter((line) => fits(line, name)).length,
  })).filter(({ name, count }) => name === 'all' || name === filter || count > 0);
  return (
    <Chips
      label="Which cards"
      isPlain
      chips={chips.map(({ name, label, count }) => ({
        label: name === 'all' ? label : `${label} (${count})`,
        isOn: name === filter,
        onTap: () => onFilter(name),
      }))}
    />
  );
}

/**
 * How many cards are not sold, large enough for one look. Nothing about money stands here: a buyer often sees the screen
 * too (D45). Without lines, which is also when the phone cannot read what waits, and before the cards were ever loaded
 * nobody knows it, and the box keeps its place.
 */
export function Unsold({
  copy: { loadedAt, isWhole },
  lines,
}: {
  copy: Copy;
  lines: readonly Line[] | undefined;
}) {
  const count = lines?.filter(({ sale }) => sale === undefined).length;
  const isKnown = count !== undefined && loadedAt > 0;
  return (
    <p className="panel unsold">
      Unsold cards <b>{isKnown ? `${count.toLocaleString('en-US')}${isWhole ? '' : '+'}` : '–'}</b>
    </p>
  );
}

/**
 * As of 9:12 AM. And for the owner how many of the cards others see. It is counted here, and not by the API, so that it is
 * of the same moment as the number above it.
 */
export function About({ copy: { loadedAt }, lines }: { copy: Copy; lines: readonly Line[] }) {
  const isOwner = useShop()?.role === 'owner';
  const { data } = useAnswer('GET /v1/subscriptions', isOwner ? {} : 'skip');
  if (loadedAt === 0) return <p />;
  const published = lines.filter(
    ({ item, sale }) => item && item.visibility !== 'private' && !sale,
  ).length;
  const limit = data?.published.limit;
  return (
    <div>
      <p className="muted">As of {timeText(loadedAt)}</p>
      {data !== undefined && (
        <p className="muted">
          {limit
            ? `${published} of ${limit} cards published`
            : `Buyers see ${published.toLocaleString('en-US')} of them`}
        </p>
      )}
    </div>
  );
}

/** What waits is on this phone, and the phone does not give it to us. */
export function Unreadable() {
  return (
    <Note
      kind="bad"
      text="This phone cannot read what waits. Close the app and open it again. Do not delete the app."
    />
  );
}

/** The list is empty: there are no cards, or none that fits. */
export function Nothing({ isAll, filter }: { isAll: boolean; filter: Filter }) {
  if (!isAll) {
    return (
      <Empty text={filter === 'all' ? 'No card fits. Try fewer words.' : 'No card fits here.'}>
        {filter !== 'all' && (
          <Button kind="second" href="/inventory">
            All my cards
          </Button>
        )}
      </Empty>
    );
  }
  return (
    <Empty text="Nothing here yet. Scan your first slab.">
      <Button kind="main" href="/sell/scan">
        Scan a slab
      </Button>
    </Empty>
  );
}

/** What is about the same cards and stands on another page. */
export function Elsewhere({ sellerId }: { sellerId: string }) {
  const payments = usePayments();
  const { data } = useAnswer(
    'GET /v1/seller/bids',
    payments ? { query: { sellerId, limit: 1 } } : 'skip',
  );
  return (
    <div className="row-buttons">
      <Button href="/deals?tab=sales">Sold cards</Button>
      {payments && (
        <Button href="/inventory/bids">
          Bids for my cards{data !== undefined && ` (${data.total})`}
        </Button>
      )}
    </div>
  );
}
