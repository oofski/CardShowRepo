'use client';
import type { ReactNode } from 'react';

import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Accounts, peopleText, WaitingPeople } from './PeopleTable.tsx';

const NEWEST = { body: { limit: 5 } };

/** Who has joined the waitlist and who has signed up last, and the way to all of them. */
export function NewestPeople() {
  const waiting = useAnswer('POST /v1/admin/waitlist/search', NEWEST);
  const accounts = useAnswer('POST /v1/admin/people/search', NEWEST);
  return (
    <div className="dash-two dash-headed">
      <Newest
        title="Waitlist"
        by={waiting}
        nobody="Nobody has joined yet."
        href="/admin/waitlist"
        those="on the waitlist"
      >
        {waiting.data && <WaitingPeople people={waiting.data.people} />}
      </Newest>
      <Newest
        title="Everybody with an account"
        by={accounts}
        nobody="Nobody has an account yet."
        href="/admin/people"
        those="with an account"
      >
        {accounts.data && <Accounts people={accounts.data.people} />}
      </Newest>
    </div>
  );
}

interface NewestProps {
  title: string;
  by: Asked<{ count: number }>;
  nobody: string;
  href: string;
  /** For a screen reader, because there are two of these links. */
  those: string;
  children: ReactNode;
}

function Newest({ title, by, nobody, href, those, children }: NewestProps) {
  return (
    <section className="stack tight">
      <div className="line start">
        <h3>{title}</h3>
        {by.data && <span className="muted">{peopleText(by.data.count)}</span>}
      </div>
      <Loaded by={by}>
        {({ count }) =>
          count === 0 ? (
            <p className="panel muted">{nobody}</p>
          ) : (
            <>
              {children}
              <Button href={href}>
                See all<span className="sr"> {those}</span>
              </Button>
            </>
          )
        }
      </Loaded>
    </section>
  );
}
