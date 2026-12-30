'use client';
import { useList } from '../../api/use-answer.ts';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { replace, useAddress } from '../../router.tsx';
import { Accounts, peopleText } from './PeopleTable.tsx';
import { useSearched } from './searched.ts';

const LISTS = [
  { show: 'all', label: 'All', nobody: 'Nobody has an account yet.' },
  { show: 'shops', label: 'Shops', nobody: 'Nobody has a shop yet.' },
  { show: 'locked', label: 'Locked', nobody: 'Nobody is locked out.' },
] as const;

/** Everybody with an account, the newest first. */
export default function People() {
  const { query } = useAddress();
  const [q, search] = useSearched();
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
            onSearch={search}
          />
        </div>
        <Chips
          label="Which people"
          isPlain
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
