'use client';
import { type Sport, SPORTS } from '@app/domain';
import { useEffect, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { Field, MoneyField, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { usePayments } from '../../person.tsx';
import { SPORT_NAMES } from '../../text/card-name.ts';
import { addressWith, countText, type Filters, TILES } from './filters.ts';

interface FilterSheetProps {
  filters: Filters;
  onShow: (next: Filters) => void;
  onClose: () => void;
}

const YEAR = /^[12]\d{3}$/;
/** A hall shares few searches at a time, so not one for each letter. */
const PAUSE_MS = 500;

/** An address can say anything, also where an amount belongs. */
const inCents = (value: unknown) => (typeof value === 'number' ? value : null);
const readYear = (text: string) => (YEAR.test(text) ? Number(text) : undefined);
const inYear = (year: number | undefined) => (year === undefined ? '' : String(year));

/** Everything that has no button of its own. It is only on the page while it is open. */
export function FilterSheet({ filters, onShow, onClose }: FilterSheetProps) {
  const payments = usePayments();
  const [sport, setSport] = useState<Sport | 'any'>(filters.sport ?? 'any');
  const [isPriced, setPriced] = useState(filters.priced !== undefined);
  const [isSent, setSent] = useState(filters.ships !== undefined);
  // undefined = nobody can tell which amount that is.
  const [from, setFrom] = useState<number | null | undefined>(inCents(filters.minPriceCents));
  const [to, setTo] = useState<number | null | undefined>(inCents(filters.maxPriceCents));
  const [firstYear, setFirstYear] = useState(inYear(filters.minYear));
  const [lastYear, setLastYear] = useState(inYear(filters.maxYear));
  // Each try leads to what is wrong, also when it is the same as before.
  const [tries, setTries] = useState(0);

  const isReadable =
    from !== undefined &&
    to !== undefined &&
    [firstYear, lastYear].every((year) => year === '' || YEAR.test(year));
  // Nobody is corrected while they type.
  const yearProblem = (year: string) =>
    year !== '' && !YEAR.test(year) && (tries > 0 || year.length === 4)
      ? 'Write the year as 2024.'
      : undefined;
  const next: Filters = {
    ...filters,
    sport: sport === 'any' ? undefined : sport,
    priced: isPriced ? 'true' : undefined,
    ships: isSent ? 'true' : undefined,
    minPriceCents: from ?? undefined,
    maxPriceCents: to ?? undefined,
    minYear: readYear(firstYear),
    maxYear: readYear(lastYear),
  };
  const total = useTotal(filters, isReadable ? next : filters);

  function clear(): void {
    setSport('any');
    setPriced(false);
    setSent(false);
    setFrom(null);
    setTo(null);
    setFirstYear('');
    setLastYear('');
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
          if (!isReadable) {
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
        <Select
          label="Sport"
          value={sport}
          onValue={setSport}
          options={[
            { value: 'any', label: 'All sports' },
            ...SPORTS.map((one) => ({ value: one, label: SPORT_NAMES[one] })),
          ]}
        />
        <Switch
          label="With a price"
          hint="Leaves out “Ask me”"
          isOn={isPriced}
          onChange={setPriced}
        />
        <div className="two">
          <MoneyField label="Price from" cents={from} onCents={setFrom} />
          <MoneyField label="Price to" cents={to} onCents={setTo} />
        </div>
        <div className="two">
          <Field
            label="Year from"
            inputMode="numeric"
            maxLength={4}
            value={firstYear}
            onValue={setFirstYear}
            problem={yearProblem(firstYear)}
          />
          <Field
            label="Year to"
            inputMode="numeric"
            maxLength={4}
            value={lastYear}
            onValue={setLastYear}
            problem={yearProblem(lastYear)}
          />
        </div>
        {payments && <Switch label="Ships to me" isOn={isSent} onChange={setSent} />}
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
