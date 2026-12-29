'use client';
import { useEffect, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Form } from '../../parts/Form.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { usePayments } from '../../person.tsx';
import {
  isReadable,
  PAUSE_MS,
  PricedFilter,
  ShipsFilter,
  SportFilter,
  TypedFilters,
  typedOf,
  withTyped,
} from './FilterFields.tsx';
import { addressWith, countText, type Filters, TILES } from './filters.ts';

interface FilterSheetProps {
  filters: Filters;
  onShow: (next: Filters) => void;
  onClose: () => void;
}

/** Everything that has no button of its own. It is only on the page while it is open. */
export function FilterSheet({ filters, onShow, onClose }: FilterSheetProps) {
  const payments = usePayments();
  const [chosen, setChosen] = useState<Filters>({
    ...filters,
    priced: filters.priced && 'true', // an address can say anything
    ships: filters.ships && 'true',
  });
  const [typed, setTyped] = useState(() => typedOf(filters));
  // Each try leads to what is wrong, also when it is the same as before.
  const [tries, setTries] = useState(0);

  const isAllRead = isReadable(typed);
  const next = withTyped(chosen, typed);
  const total = useTotal(filters, isAllRead ? next : filters);

  function clear(): void {
    setChosen({ ...chosen, sport: undefined, priced: undefined, ships: undefined });
    setTyped(typedOf({}));
  }

  return (
    <Sheet
      title="Filters"
      isOpen
      onClose={onClose}
      bar={
        <Button kind="main" isSubmit="filters">
          {total === undefined ? 'Show cards' : `Show ${countText(total)}`}
        </Button>
      }
    >
      <Form
        id="filters"
        error={tries}
        onSend={() => {
          if (!isAllRead) {
            setTries(tries + 1);
            return;
          }
          onClose();
          onShow(next);
        }}
      >
        <div className="line">
          <p className="muted">Only cards that fit all of this.</p>
          <Button onTap={clear}>Clear</Button>
        </div>
        <SportFilter filters={chosen} onChange={setChosen} />
        <PricedFilter filters={chosen} onChange={setChosen} />
        <TypedFilters typed={typed} onTyped={setTyped} isSettled={tries > 0 || undefined} />
        {payments && <ShipsFilter filters={chosen} onChange={setChosen} />}
      </Form>
    </Sheet>
  );
}

/**
 * How many cards there would be. It is the same request that the page sends afterwards, so the number costs nothing when
 * somebody then takes it. Undefined until it is known, and as long as nothing is different.
 */
function useTotal(present: Filters, next: Filters) {
  const wanted = addressWith('', next);
  const [asked, setAsked] = useState(addressWith('', present));
  const isSame = wanted === addressWith('', present);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(wanted), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const isAsked = !isSame && asked === wanted;
  const { data } = useList(
    'GET /v1/listings',
    isAsked ? { query: { ...next, limit: TILES } } : 'skip',
  );
  return data?.[0]?.total;
}
