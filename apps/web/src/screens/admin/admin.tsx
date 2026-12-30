'use client';
import './dashboard.css';

import { Chips } from '../../parts/Chips.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { replace, useAddress } from '../../router.tsx';
import { Business } from './Business.tsx';
import { NewestPeople } from './NewestPeople.tsx';
import { DAYS, type Days } from './numbers.ts';
import { Operations } from './Operations.tsx';
import { Team } from './Team.tsx';
import { TestingMode } from './TestingMode.tsx';
import { Wishes } from './Wishes.tsx';

/** The address of this page. What somebody has chosen stands in it, so it is still so when they come back. */
function addressOf({ days, isLong }: { days: Days; isLong: boolean }): string {
  const query = new URLSearchParams({ days, ...(isLong && { shows: 'all' }) });
  return `/admin?${query.toString()}`;
}

/** Everything that the owner looks at: the business, who came last, the servers and what waits, and what should be different. */
export default function Dashboard() {
  const { query } = useAddress();
  const days = DAYS.find((one) => one === query.get('days')) ?? '30';
  const isLong = query.get('shows') === 'all';
  return (
    <Frame title="Dashboard" back="/account">
      <div className="dash">
        {/* endTesting() in world.ts leads here. */}
        {query.get('testing') === 'over' && <Note kind="info" text="Testing has ended." />}
        <section className="stack" aria-labelledby="business">
          <Chips
            label="Days for the numbers of the business"
            isPlain
            isWrapped
            chips={DAYS.map((one) => ({
              label: `${one} days`,
              isOn: one === days,
              onTap: () => replace(addressOf({ days: one, isLong })),
            }))}
          />
          <div>
            <h2 id="business">Business</h2>
            <Business days={days} />
          </div>
        </section>
        <section className="stack" aria-labelledby="testing">
          <h2 id="testing">Testing mode</h2>
          <TestingMode />
        </section>
        <section className="stack" aria-labelledby="people">
          <h2 id="people">People</h2>
          <div className="dash-parts">
            <NewestPeople />
            <Team />
          </div>
        </section>
        <section className="stack" aria-labelledby="operations">
          <h2 id="operations">Operations</h2>
          <Operations allShows={isLong ? undefined : addressOf({ days, isLong: true })} />
        </section>
        <section className="stack" aria-labelledby="changes">
          <h2 id="changes">Changes</h2>
          <Wishes />
        </section>
      </div>
    </Frame>
  );
}
