'use client';
import { type FocusEvent, useEffect, useEffectEvent, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { usePayments } from '../../person.tsx';
import { cameBack, useAddress } from '../../router.tsx';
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
import { useShows } from './the-show.ts';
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

/** For so long the filters wait for the shows. */
const SHOWS_MS = 3_000;

/**
 * The filters beside the cards of a computer. The switch for the show is the first of them. When it came after the others
 * they would move, and somebody would tap on it in place of the one that they wanted.
 */
export function FilterSide(props: FilterSideProps) {
  const { data, error } = useShows().list;
  const [isReady, setReady] = useState(false);
  if (!isReady && (data !== undefined || error !== null)) setReady(true);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SHOWS_MS);
    return () => clearTimeout(timer);
  }, []);
  return isReady ? <Fields {...props} /> : <Loading />;
}

/** The address says what is on, and each change is in it at once. */
function Fields({ filters, switches, onFilter }: FilterSideProps) {
  const payments = usePayments();
  const { path } = useAddress();
  const list = useList('GET /v1/listings', { query: { ...filters, limit: TILES } }); // that of the page
  const address = addressWith('', filters);
  const [known, setKnown] = useState(filters);
  const [typed, setTyped] = useState(() => typedOf(filters));
  const [isSettled, setSettled] = useState(true);
  if (addressWith('', known) !== address) {
    setKnown(filters);
    setTyped(cameBack() ? typedOf(filters) : typedFor(filters, known, typed));
  }

  function filterTyped(): void {
    const next = withTyped(filters, typed);
    if (addressWith('', next) !== address) onFilter(next);
  }
  /** The next page is there a moment after its address. A filter now would take somebody back from it. */
  const isHere = () => location.pathname === path;
  const settle = useEffectEvent(() => {
    if (isHere()) {
      setSettled(true);
      filterTyped();
    } else setTyped({ ...typed }); // one more pause, because they can still come back
  });
  useEffect(() => {
    if (isSettled) return;
    const timer = setTimeout(settle, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, isSettled]);
  const leavePage = useEffectEvent(() => {
    if (!isSettled && isHere()) filterTyped();
  });
  // Nothing is lost when the window gets too narrow for this in the middle of the pause.
  useEffect(() => () => leavePage(), []);

  /**
   * Whoever goes on to another filter does not wait. For everything else the pause begins anew: other cards, or the words
   * for what is wrong, would move what somebody is about to click, and the click would miss it.
   */
  function leaveField({ currentTarget, relatedTarget }: FocusEvent): void {
    setTyped({ ...typed });
    if (currentTarget.contains(relatedTarget)) filterTyped();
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
        areYearsSettled={isSettled}
        areAmountsSettled={isSettled}
      />
      <Button kind="second" onTap={clear}>
        Clear filters
      </Button>
    </div>
  );
}
