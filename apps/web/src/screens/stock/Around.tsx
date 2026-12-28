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
      chips={chips.map(({ name, label, count }) => ({
        label: name === 'all' ? label : `${label} (${count})`,
        isOn: name === filter,
        onTap: () => onFilter(name),
      }))}
    />
  );
}

/**
 * 214 cards on this phone, as of 9:12 AM. And for the owner how many of them others see. Both are counted here, and not by
 * the API, so that they are of the same moment.
 */
export function About({ copy: { loadedAt }, lines }: { copy: Copy; lines: readonly Line[] }) {
  const isOwner = useShop()?.role === 'owner';
  const { data } = useAnswer('GET /v1/subscriptions', isOwner ? {} : 'skip');
  if (loadedAt === 0) return <p />;
  const count = lines.length;
  const shown = lines.filter(
    ({ item, sale }) => item && item.visibility !== 'private' && !sale,
  ).length;
  const limit = data?.published.limit;
  return (
    <div>
      <p>
        <b>
          {count.toLocaleString('en-US')} {count === 1 ? 'card' : 'cards'}
        </b>{' '}
        <span className="muted">as of {timeText(loadedAt)}</span>
      </p>
      {data !== undefined && (
        <p className="muted">
          {limit
            ? `${shown} of ${limit} cards are shown`
            : `Buyers see ${shown.toLocaleString('en-US')} of them`}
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
        {filter !== 'all' && <Button href="/inventory">All my cards</Button>}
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
