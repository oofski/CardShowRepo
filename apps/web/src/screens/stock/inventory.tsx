'use client';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';

import type { AskedList } from '../../api/use-answer.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { type Copy, mustReload, useCopy } from '../../offline/copy.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading, Old } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { toast } from '../../parts/toast.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { usePayments, useShop } from '../../person.tsx';
import { cameBack, replace, useAddress } from '../../router.tsx';
import { timeText } from '../../text/times.ts';
import { ChooseRow, Row } from './Rows.tsx';
import { type Outcome, OutcomeSheet, ShowSheet, useShowMany } from './ShowSheet.tsx';
import { type Sellable, SoldSheet } from './SoldSheet.tsx';
import { type Filter, FILTERS, fits, type Line, linesOf, readFilter, search } from './stock.ts';
import './stock.css';

/** So many lines at once. 5,000 of them would stop an older phone for seconds. */
const STEP = 50;
/** For somebody who comes back from the page of a card. */
let before = { words: '', shown: STEP };

/** The own cards that are not sold, from the copy on this phone, so all of it works without a connection but showing them. */
export default function Inventory() {
  const shop = useShop();
  const { query } = useAddress();
  const copy = useCopy();
  const waiting = useWaiting();
  const filter = readFilter(query.get('show'));
  const [first] = useState(() => (cameBack() ? before : { words: '', shown: STEP }));
  const [words, setWords] = useState(first.words);
  const [shown, setShown] = useState(first.shown);
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [selling, setSelling] = useState<Sellable>();
  const [isShowing, setShowing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  useEffect(() => {
    before = { words, shown };
  }, [words, shown]);

  const sellerId = shop?.sellerId ?? '';
  const { show, bulk } = useShowMany(sellerId);
  const wanted = useDeferredValue(words);
  const lines = useMemo(
    () => linesOf(copy.items, waiting, sellerId),
    [copy.items, waiting, sellerId],
  );
  const found = useMemo(
    () => search(lines, wanted).filter((line) => fits(line, filter)),
    [lines, wanted, filter],
  );
  const isKnown = copy.loadedAt > 0 || lines.length > 0;

  function choose(next: Filter): void {
    setShown(STEP);
    replace(next === 'all' ? '/inventory' : `/inventory?show=${next}`);
  }
  /** What nobody has sent or sold yet. The rest cannot be shown. */
  const mayChoose = ({ item, sale }: Line) => item !== undefined && sale === undefined;
  const all = found.filter(mayChoose).map(({ id }) => id);
  const ids = [...(chosen ?? [])].filter((id) => copy.items.some((item) => item.id === id));

  function say(next: Outcome): void {
    setShowing(false);
    setChosen(undefined);
    if (next.refused.length > 0) setOutcome(next);
    else toast(`${next.done} ${next.way === 'private' ? 'taken down' : 'shown now'}.`);
    if (next.refused.some(({ reason }) => reason === 'not_found')) mustReload();
  }
  async function takeDown() {
    const isSure = await ask({
      title: `Take down ${ids.length} ${ids.length === 1 ? 'card' : 'cards'}?`,
      text: 'Only you see them then. They stay in your inventory.',
      yes: 'Take them down',
      no: 'No',
    });
    if (!isSure) return;
    const next = await show(ids, 'private');
    if (next !== undefined) say(next);
  }

  return (
    <Frame
      title="Inventory"
      top={
        <SearchField
          label="Search your cards"
          placeholder="Search your cards"
          value={first.words}
          onSearch={setWords}
          onText={(text) => {
            setWords(text);
            setShown(STEP);
          }}
        />
      }
      under={<Filters lines={lines} filter={filter} onFilter={choose} />}
      bar={
        chosen && (
          <>
            <Button
              kind="main"
              needsConnection
              isDisabled={ids.length === 0}
              onTap={() => setShowing(true)}
            >
              Show {ids.length}
            </Button>
            <Button
              kind="second"
              needsConnection
              isDisabled={ids.length === 0}
              isBusy={bulk.isSending}
              onTap={takeDown}
            >
              Take down
            </Button>
          </>
        )
      }
    >
      <div className="stack narrow">
        <WorkingFor />
        {copy.error !== null &&
          (copy.loadedAt > 0 ? (
            <Old by={copy} />
          ) : (
            <Refused by={{ route: 'GET /v1/items', error: copy.error, reload: copy.reload }} />
          ))}
        <Refused by={bulk} />
        <div className="line">
          {chosen === undefined ? (
            <>
              <About copy={copy} count={lines.length} />
              {all.length > 0 && <Button onTap={() => setChosen(new Set())}>Select</Button>}
            </>
          ) : (
            <>
              <p role="status">
                <b>{ids.length}</b> selected
              </p>
              <span className="answers">
                <Button onTap={() => setChosen(new Set(all))}>Select all {all.length}</Button>
                <Button onTap={() => setChosen(undefined)}>Cancel</Button>
              </span>
            </>
          )}
        </div>
        {!isKnown && copy.error === null && <Loading shapes="rows" onAgain={copy.reload} />}
        {isKnown && found.length === 0 && <Nothing isAll={lines.length === 0} filter={filter} />}
        {found.length > 0 && (
          <ul className="rows">
            {found
              .slice(0, shown)
              .map((line) =>
                chosen === undefined ? (
                  <Row key={line.id} line={line} onSell={setSelling} />
                ) : (
                  <ChooseRow
                    key={line.id}
                    line={line}
                    isDisabled={!mayChoose(line)}
                    isOn={chosen.has(line.id)}
                    onChange={(isOn) => setChosen(withOrWithout(chosen, line.id, isOn))}
                  />
                ),
              )}
          </ul>
        )}
        <More list={moreOf(found.length > shown, () => setShown(shown + STEP))} />
        {!copy.isWhole && (
          <p className="muted">
            The newest {copy.items.length.toLocaleString('en-US')} of your cards are on this phone.
          </p>
        )}
        {chosen === undefined && isKnown && <Elsewhere sellerId={sellerId} />}
      </div>
      {selling && <SoldSheet sold={selling} isOpen onClose={() => setSelling(undefined)} />}
      <ShowSheet
        ids={ids}
        sellerId={sellerId}
        isOpen={isShowing}
        onClose={() => setShowing(false)}
        onOutcome={say}
      />
      <OutcomeSheet outcome={outcome} sellerId={sellerId} onClose={() => setOutcome(undefined)} />
    </Frame>
  );
}

function withOrWithout(ids: ReadonlySet<string>, id: string, isOn: boolean): Set<string> {
  const next = new Set(ids);
  if (isOn) next.add(id);
  else next.delete(id);
  return next;
}

/** All of the list is on the phone. <More> brings the next lines onto the page. */
const moreOf = (hasMore: boolean, loadMore: () => void): AskedList<unknown> => ({
  route: 'GET /v1/items',
  data: [],
  error: null,
  isOld: false,
  loadedAt: 0,
  isLoading: false,
  reload: () => {},
  hasMore,
  isLoadingMore: false,
  isMoreMissing: false,
  loadMore,
});

/** Only those that find something, with how many. */
function Filters({
  lines,
  filter,
  onFilter,
}: {
  lines: readonly Line[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  const chips = FILTERS.map(({ name, label }) => ({
    name,
    label,
    count: lines.filter((line) => fits(line, name)).length,
  })).filter(({ name, count }) => name === 'all' || name === filter || count > 0);
  return (
    <Chips
      label="Which cards"
      chips={chips.map(({ name, label, count }) => ({
        label: name === 'all' ? label : `${label} (${count})`,
        isOn: name === filter,
        onTap: () => onFilter(name),
      }))}
    />
  );
}

/** 214 cards on this phone, as of 9:12 AM. And for the owner how many of them others see. */
function About({ copy, count }: { copy: Copy; count: number }) {
  const isOwner = useShop()?.role === 'owner';
  const { data } = useAnswer('GET /v1/subscriptions', isOwner ? {} : 'skip');
  if (copy.loadedAt === 0) return <p />;
  const { count: published, limit } = data?.published ?? {};
  return (
    <div>
      <p>
        <b>
          {count.toLocaleString('en-US')} {count === 1 ? 'card' : 'cards'}
        </b>{' '}
        <span className="muted">as of {timeText(copy.loadedAt)}</span>
      </p>
      {published !== undefined && (
        <p className="muted">
          {limit ? `${published} of ${limit} cards are shown` : `${published} are shown`}
        </p>
      )}
    </div>
  );
}

function Nothing({ isAll, filter }: { isAll: boolean; filter: Filter }) {
  if (!isAll) {
    return (
      <Empty text={filter === 'all' ? 'No card fits. Try fewer words.' : 'No card fits here.'}>
        {filter !== 'all' && <Button href="/inventory">All my cards</Button>}
      </Empty>
    );
  }
  return (
    <Empty text="Nothing here yet. Scan your first slab.">
      <Button kind="main" href="/sell/scan">
        Scan a slab
      </Button>
    </Empty>
  );
}

/** What is about the same cards and stands on another page. */
function Elsewhere({ sellerId }: { sellerId: string }) {
  const payments = usePayments();
  const { data } = useAnswer(
    'GET /v1/seller/bids',
    payments ? { query: { sellerId, limit: 1 } } : 'skip',
  );
  return (
    <div className="answers">
      <Button href="/deals?tab=sales">Sold cards</Button>
      {payments && (
        <Button href="/inventory/bids">
          Bids for my cards{data !== undefined && ` (${data.total})`}
        </Button>
      )}
    </div>
  );
}
