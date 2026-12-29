'use client';
import { useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { cameBack, replace, useAddress } from '../../router.tsx';
import { Accounts, MOST_LETTERS, peopleText } from './PeopleTable.tsx';

const LISTS = [
  { show: 'all', label: 'All', nobody: 'Nobody has an account yet.' },
  { show: 'shops', label: 'Shops', nobody: 'Nobody has a shop yet.' },
  { show: 'locked', label: 'Locked', nobody: 'Nobody is locked out.' },
] as const;

/**
 * What was searched last, for the way back from the page of a person. It can be an email or a phone number, so it is
 * only in the memory of this page, which begins anew after signing out, and never in the address.
 */
let last = '';

/** Everybody with an account, the newest first. */
export default function People() {
  const { query } = useAddress();
  const [q, setQ] = useState(() => (cameBack() ? last : ''));
  const [all] = LISTS;
  const { show, nobody } = LISTS.find((one) => one.show === query.get('show')) ?? all;
  const list = useList('POST /v1/admin/people/search', { body: { show, q } });
  const people = list.data?.flatMap((page) => page.people) ?? [];
  return (
    <Frame title="People" back="/admin">
      <div className="stack">
        <div className="people-search">
          <SearchField
            label="Search people"
            placeholder="Name, email or phone number"
            value={q}
            onSearch={(words) => {
              last = words.slice(0, MOST_LETTERS);
              setQ(last);
            }}
          />
        </div>
        <Chips
          label="Which people"
          isWrapped
          chips={LISTS.map((one) => ({
            label: one.label,
            isOn: one.show === show,
            onTap: () => replace(one === all ? '/admin/people' : `/admin/people?show=${one.show}`),
          }))}
        />
        <Loaded by={list}>
          {([page]) => (
            <>
              <p className="muted" role="status">
                {peopleText(page?.count ?? 0)}
              </p>
              {people.length === 0 ? (
                <Empty text={q === '' ? nobody : NOBODY_FITS} />
              ) : (
                <>
                  <Accounts people={people} />
                  <More list={list} />
                </>
              )}
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

const NOBODY_FITS = 'Nobody fits. Try a part of the name, the email or the phone number.';
