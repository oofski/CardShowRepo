'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { usePayments } from '../../person.tsx';
import { cameBack } from '../../router.tsx';
import {
  PAUSE_MS,
  PricedFilter,
  ShipsFilter,
  SportFilter,
  TypedFilters,
  typedFor,
  typedOf,
  withTyped,
} from './FilterFields.tsx';
import { addressWith, type Filters, TILES } from './filters.ts';
import { HowMany } from './Tiles.tsx';

interface FilterSideProps {
  filters: Filters;
  /** Those that have a button of their own on a phone. */
  switches: readonly { label: string; isOn: boolean; onTap: () => void }[];
  onFilter: (next: Filters) => void;
}

/** All that is in here. What a link has narrowed down stands above the cards, and stays. */
const NONE = {
  showId: undefined,
  graded: undefined,
  rookie: undefined,
  autograph: undefined,
  priced: undefined,
  ships: undefined,
  sport: undefined,
} satisfies Filters;

/** The filters beside the cards of a computer. The address says what is on, and each change is in it at once. */
export function FilterSide({ filters, switches, onFilter }: FilterSideProps) {
  const payments = usePayments();
  const list = useList('GET /v1/listings', { query: { ...filters, limit: TILES } }); // that of the page
  const address = addressWith('', filters);
  const [known, setKnown] = useState(address);
  const [typed, setTyped] = useState(() => typedOf(filters));
  const [isSettled, setSettled] = useState(true);
  if (known !== address) {
    setKnown(address);
    setTyped(cameBack() ? typedOf(filters) : typedFor(filters, typed));
  }

  function filterTyped(): void {
    const next = withTyped(filters, typed);
    if (addressWith('', next) !== address) onFilter(next);
  }
  const settle = useEffectEvent(() => {
    setSettled(true);
    filterTyped();
  });
  useEffect(() => {
    if (isSettled) return;
    const timer = setTimeout(settle, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, isSettled]);

  /**
   * Whoever goes on does not wait. Only what is wrong shows a pause later: its words move the button at the end, and a tap
   * on that would miss it when they come in the same moment.
   */
  function leaveField(): void {
    setTyped({ ...typed });
    filterTyped();
  }

  function clear(): void {
    setTyped(typedOf({}));
    setSettled(true);
    onFilter(withTyped({ ...filters, ...NONE }, typedOf({})));
  }

  return (
    <div className="stack" onBlur={leaveField}>
      <HowMany list={list} showId={filters.showId} />
      <div>
        {switches.map(({ label, isOn, onTap }) => (
          <Switch key={label} label={label} isOn={isOn} onChange={onTap} />
        ))}
        <PricedFilter filters={filters} onChange={onFilter} />
        {payments && <ShipsFilter filters={filters} onChange={onFilter} />}
      </div>
      <SportFilter filters={filters} onChange={onFilter} />
      <TypedFilters
        typed={typed}
        onTyped={(next) => {
          setTyped(next);
          setSettled(false);
        }}
        isSettled={isSettled}
      />
      <Button kind="second" onTap={clear}>
        Clear filters
      </Button>
    </div>
  );
}
