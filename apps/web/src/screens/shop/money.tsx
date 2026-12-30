'use client';
import './shop.css';

import { useState } from 'react';

import { now } from '../../api/clock.ts';
import { issueText } from '../../api/refusals.ts';
import { Chips } from '../../parts/Chips.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { replace, useAddress } from '../../router.tsx';
import { type Days, daysOf, type Period, PERIOD_NAMES, PERIODS, today } from './days.ts';
import { Expenses } from './Expenses.tsx';
import { Profit, SalesList, ShowList } from './Profit.tsx';

const TABS = { profit: 'Profit', sales: 'Sales', shows: 'Shows', expenses: 'Expenses' };
type Tab = keyof typeof TABS;
const TAB_NAMES = Object.keys(TABS) as Tab[]; // of an object that is written right here

/** What the shop earned and spent. Only its owner sees this. */
export default function Money() {
  const { query } = useAddress();
  const tab = TAB_NAMES.find((one) => one === query.get('tab')) ?? 'profit';
  const period = PERIODS.find((one) => one === query.get('days')) ?? 'month';
  // On the page and not in the address: a report of some days is nothing to come back to.
  const [chosen, setChosen] = useState<Days>({ from: daysOf('month', today(now())).from ?? '' });
  const isWrong = Boolean(chosen.from && chosen.to && chosen.from > chosen.to);
  const days = period === 'days' ? withoutEmpty(chosen) : daysOf(period, today(now()));
  const hrefOf = (to: Tab, when: Period) => `/seller/money?tab=${to}&days=${when}`;
  return (
    <Frame title="Money" back="/account">
      <div className="narrow stack">
        <Chips
          label="Money"
          isPlain
          isWrapped
          chips={TAB_NAMES.map((one) => ({
            label: TABS[one],
            isOn: one === tab,
            href: hrefOf(one, period),
          }))}
        />
        {(tab === 'profit' || tab === 'sales') && (
          <>
            <Select
              label="When"
              value={period}
              onValue={(when) => replace(hrefOf(tab, when))}
              options={PERIODS.map((one) => ({ value: one, label: PERIOD_NAMES[one] }))}
            />
            {period === 'days' && (
              <div className="two">
                <Field
                  label="First day"
                  type="date"
                  value={chosen.from ?? ''}
                  onValue={(from) => setChosen({ ...chosen, from })}
                />
                <Field
                  label="Last day"
                  type="date"
                  value={chosen.to ?? ''}
                  onValue={(to) => setChosen({ ...chosen, to })}
                  problem={isWrong ? issueText('/to', 'before_from') : undefined}
                />
              </div>
            )}
          </>
        )}
        {tab === 'profit' && !isWrong && <Profit days={days} salesHref={hrefOf('sales', period)} />}
        {tab === 'sales' && !isWrong && <SalesList days={days} />}
        {tab === 'shows' && <ShowList />}
        {tab === 'expenses' && <Expenses />}
      </div>
    </Frame>
  );
}

const withoutEmpty = ({ from, to }: Days): Days => ({ ...(from && { from }), ...(to && { to }) });
