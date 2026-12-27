'use client';
import { useEffect, useRef, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { type Chip, Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Select } from '../../parts/Field.tsx';
import { Frame, PersonIcons } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { usePayments } from '../../person.tsx';
import { go, replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { gradeText } from '../../text/card-name.ts';
import { AskForNews } from '../people/PhoneNews.tsx';
import { useAccountFirst, useWish } from './account-first.ts';
import {
  addressWith,
  countHidden,
  countText,
  type Filters,
  readFilters,
  TILES,
} from './filters.ts';
import { FilterSheet } from './FilterSheet.tsx';
import { useShows, useTheShow } from './the-show.ts';
import { FoundCards } from './Tiles.tsx';
import { WantSheet } from './WantSheet.tsx';

const SWITCHES = [
  { name: 'graded', label: 'Graded' },
  { name: 'rookie', label: 'Rookies' },
  { name: 'autograph', label: 'Autographs' },
] as const;

const SORTS = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'newest', label: 'Newest' },
  { value: 'price_low', label: 'Lowest price' },
  { value: 'price_high', label: 'Highest price' },
] as const;

export default function AllCards() {
  const { path, query } = useAddress();
  const { ships, ...others } = readFilters(query);
  // Nobody reads a word about shipping while nobody can buy online, so a link cannot ask for it either.
  const filters: Filters = usePayments() && ships ? { ...others, ships } : others;
  const { q = '' } = filters;
  // What stands in the search field. It is no state, because the whole list would be drawn again with each letter.
  const typed = useRef(q);
  useEffect(() => {
    typed.current = q;
  }, [q]);
  /** What the sheet begins with, as long as it is open. */
  const [filtering, setFiltering] = useState<Filters>();

  /**
   * A filter is no step back: the back button would take them away one by one. With new words in the search field it is a
   * search too, or the page would show the words above cards that have nothing to do with them.
   */
  function filter(next: Filters): void {
    const words = typed.current.trim();
    const open = words === q.trim() ? replace : go;
    open(addressWith(path, { ...next, q: words }));
    scrollTo(0, 0);
  }

  const switches = SWITCHES.map(({ name, label }) => ({
    label,
    isOn: filters[name] !== undefined,
    onTap: () => filter({ ...filters, [name]: filters[name] ? undefined : 'true' }),
  }));
  const hidden = countHidden(filters);
  const chips: Chip[] = [
    {
      label: hidden === 0 ? 'Filters' : `Filters (${hidden})`,
      icon: 'sliders',
      onTap: () => setFiltering({ ...filters, q: typed.current.trim() || undefined }),
    },
    ...useShowChip(filters, filter),
    ...narrowed(filters).map(({ label, rest }) => ({
      label,
      isOn: true,
      onTap: () => filter(rest),
    })),
    ...switches,
  ];
  return (
    <Frame
      title="All cards"
      top={
        <SearchField
          label="Search cards"
          placeholder="Player, set or number"
          value={q}
          onText={(text) => {
            typed.current = text;
          }}
          onSearch={(text) => go(addressWith(path, { ...filters, q: text }))}
        />
      }
      icons={<PersonIcons />}
      under={<Chips label="Filters" chips={chips} />}
    >
      {/* Each search is a list of its own, so that going back to one shows it as it was. */}
      <Results key={addressWith('', filters)} filters={filters} onFilter={filter} />
      {filtering && (
        <FilterSheet filters={filtering} onShow={filter} onClose={() => setFiltering(undefined)} />
      )}
    </Frame>
  );
}

/** What is at the show where this phone is. Nothing when no show is on. */
function useShowChip(filters: Filters, filter: (next: Filters) => void): Chip[] {
  const { show, on, choose: remember } = useTheShow();
  const isOn = filters.showId !== undefined;
  if (on.length === 0 && !isOn) return [];
  const add = async () => {
    const showId =
      show?.id ??
      (await choose({
        title: 'Which show are you at?',
        options: on.map(({ id, name }) => ({ value: id, label: name })),
      }));
    if (showId === undefined) return;
    remember(showId);
    filter({ ...filters, showId });
  };
  const onTap = () => (isOn ? filter({ ...filters, showId: undefined }) : run(add));
  return [{ label: 'At the show', isOn, onTap }];
}

/** A link can also ask for one seller, one table or one card. Nobody would know why the rest is missing. */
function narrowed(filters: Filters): { label: string; rest: Filters }[] {
  const { seller, boothId, cardId, sealedProductId, grader, grade, raw, ...others } = filters;
  const card = { cardId, sealedProductId, grader, grade, raw };
  const isOne = Object.values(card).some((value) => value !== undefined);
  const copy = raw ? 'Raw' : gradeText(grader ? { grader, grade: grade ?? null } : null);
  return [
    ...(seller === undefined
      ? []
      : [{ label: `@${seller}`, rest: { ...others, ...card, boothId } }]),
    ...(boothId === undefined
      ? []
      : [{ label: 'One table', rest: { ...others, ...card, seller } }]),
    ...(isOne
      ? [
          {
            label: copy === undefined ? 'One card' : `One card, ${copy}`,
            rest: { ...others, seller, boothId },
          },
        ]
      : []),
  ];
}

interface ResultsProps {
  filters: Filters;
  onFilter: (next: Filters) => void;
}

function Results({ filters, onFilter }: ResultsProps) {
  const list = useList('GET /v1/listings', { query: { ...filters, limit: TILES } });
  const city = useShows().data?.shows.find(({ id }) => id === filters.showId)?.city;
  return (
    <Loaded by={list} shapes="tiles">
      {([first]) => {
        if (first === undefined || first.total.count === 0) {
          return <Nothing filters={filters} />;
        }
        return (
          <div className="stack tight">
            <div className="line">
              <p role="status">
                <b>{countText(first.total)}</b>
                {city !== undefined && <span className="muted"> in {city}</span>}
              </p>
              <Select
                label="Sort"
                isBare
                value={filters.sort ?? 'recommended'}
                options={SORTS}
                onValue={(sort) =>
                  onFilter({ ...filters, sort: sort === 'recommended' ? undefined : sort })
                }
              />
            </div>
            {first.corrections.map(({ typed, used }) => (
              <p key={typed}>
                Nothing for {typed}. Showing {used.join(' or ')}.
              </p>
            ))}
            <FoundCards list={list} />
          </div>
        );
      }}
    </Loaded>
  );
}

function Nothing({ filters }: { filters: Filters }) {
  const { path } = useAddress();
  const first = useAccountFirst();
  const [isWanted, setWanted] = useState(false);
  const [isSaved, setSaved] = useState(false);
  useWish(undefined, ({ what }) => setWanted(what === 'want'));
  const { q, sort: _sort, ...others } = filters;
  if (q === undefined && Object.keys(others).length === 0) {
    return <Empty text="No cards yet. Sellers add them before the show." />;
  }
  return (
    <>
      <Empty text="No card fits. Try fewer words, or clear the filters.">
        {q !== undefined && (
          <Button kind="main" onTap={() => first(() => setWanted(true), { what: 'want' })}>
            Tell me when one is for sale
          </Button>
        )}
        <Button onTap={() => go(path)}>Clear filters</Button>
      </Empty>
      {isSaved && <AskForNews after="want" />}
      <WantSheet
        {...(q !== undefined && { words: q })}
        isOpen={isWanted}
        onClose={() => setWanted(false)}
        onSaved={() => setSaved(true)}
      />
    </>
  );
}
