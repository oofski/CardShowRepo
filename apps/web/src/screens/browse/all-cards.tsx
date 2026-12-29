'use client';
import './browse.css';
import './filter-side.css';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { later, loadLater } from '../../later.ts';
import { choose } from '../../parts/ask.tsx';
import { type Chip, Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Select } from '../../parts/Field.tsx';
import { Frame, fromWidth, PersonIcons } from '../../parts/Frame.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { usePayments } from '../../person.tsx';
import { go, replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { gradeText } from '../../text/card-name.ts';
import { NewTerms } from '../people/Legal.tsx';
import {
  addressWith,
  countHidden,
  type Filters,
  NOTHING_FITS,
  readFilters,
  TILES,
} from './filters.ts';
import { useTheShow } from './the-show.ts';
import { FoundCards, HowMany } from './Tiles.tsx';

const useFilterSheet = later(() => import('./FilterSheet.tsx'));
const useFilterSide = later(() => import('./FilterSide.tsx'));
const useSoldBar = later(() => import('./SoldBar.tsx'));
/** From here on the filters have room beside the cards, as in filter-side.css. */
const useIsWide = fromWidth(1_200);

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
  const sheet = useFilterSheet(filtering !== undefined);
  const closeSheet = () => setFiltering(undefined);
  const isWide = useIsWide();
  const side = useFilterSide(isWide);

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

  const atShow = useShowSwitch(filters, filter);
  const switches = SWITCHES.map(({ name, label }) => ({
    label,
    isOn: filters[name] !== undefined,
    onTap: () => filter({ ...filters, [name]: filters[name] ? undefined : 'true' }),
  }));
  const hidden = countHidden(filters);
  const lookUp: Chip = { label: 'Look up a slab', icon: 'scan', href: '/look-up' };
  const chosen = narrowed(filters).map(({ label, rest }) => ({
    label,
    isOn: true,
    onTap: () => filter(rest),
  }));
  const chips: Chip[] = [
    {
      label: hidden === 0 ? 'Filters' : `Filters (${hidden})`,
      icon: 'sliders',
      onTap: () => setFiltering({ ...filters, q: typed.current.trim() || undefined }),
    },
    lookUp,
    ...atShow,
    ...chosen,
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
      under={
        isWide ? (
          <Chips label="This list" chips={[lookUp, ...chosen]} />
        ) : (
          <Chips label="Filters" chips={chips} />
        )
      }
    >
      <div className="above-cards">
        <NewTerms />
      </div>
      <div className="with-filters">
        {/* Never at the same time as the sheet, or a screen reader would read each filter twice. */}
        {isWide && filtering === undefined && (
          <section className="filter-side" aria-label="Filters">
            {side ? (
              <side.FilterSide
                filters={filters}
                switches={[...atShow, ...switches]}
                onFilter={filter}
              />
            ) : (
              <Loading />
            )}
          </section>
        )}
        {/* Each search is a list of its own, so that going back to one shows it as it was. */}
        <div key={addressWith('', filters)}>
          <Results filters={filters} onFilter={filter} isBeside={isWide} />
        </div>
      </div>
      {filtering && sheet && (
        <sheet.FilterSheet filters={filtering} onShow={filter} onClose={closeSheet} />
      )}
      {filtering && !sheet && (
        <Sheet title="Filters" isOpen onClose={closeSheet}>
          <Loading />
        </Sheet>
      )}
    </Frame>
  );
}

/** What is at the show where this phone is. Nothing when no show is on. */
function useShowSwitch(filters: Filters, filter: (next: Filters) => void) {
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
  /** The filters stand beside the cards. They say how many there are, and have the button that clears them. */
  isBeside: boolean;
}

function Results({ filters, onFilter, isBeside }: ResultsProps) {
  const list = useList('GET /v1/listings', { query: { ...filters, limit: TILES } });
  const bar = useSoldBar(list.data !== undefined); // the cards come first
  return (
    <Loaded by={list} shapes="tiles">
      {([first]) => {
        if (first === undefined || first.total.count === 0) {
          return <Nothing filters={filters} isBeside={isBeside} />;
        }
        return (
          <div className="stack tight">
            <div className="line">
              {!isBeside && <HowMany list={list} showId={filters.showId} />}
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
            {bar && <bar.SoldBar filters={filters} />}
          </div>
        );
      }}
    </Loaded>
  );
}

// Comes later, with the form for the want list: hardly anybody needs it at the start.
const NothingFits = lazy(() => loadLater(() => import('./NothingFits.tsx')));

function Nothing({ filters, isBeside }: Pick<ResultsProps, 'filters' | 'isBeside'>) {
  const { q, sort: _sort, ...others } = filters;
  if (q === undefined && Object.keys(others).length === 0) {
    return <Empty text="No cards yet. Sellers add them before the show." />;
  }
  return (
    <Suspense fallback={<Empty text={NOTHING_FITS} />}>
      <NothingFits q={q} isBeside={isBeside} />
    </Suspense>
  );
}
