'use client';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';

import { now } from '../../api/clock.ts';
import type { AskedList } from '../../api/use-answer.ts';
import { mustReload, useCopy } from '../../offline/copy.ts';
import { useReading, useWaiting } from '../../offline/waiting.ts';
import { useIsHere } from '../../here.ts';
import { ask } from '../../parts/ask.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading, Old } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { toast } from '../../parts/toast.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { useShop } from '../../person.tsx';
import { cameBack, replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { About, Elsewhere, Filters, Nothing, Unreadable, Unsold } from './Around.tsx';
import { ChooseRow, Row } from './Rows.tsx';
import {
  type Outcome,
  OutcomeSheet,
  outcomeText,
  ShowSheet,
  tellLate,
  titleOf,
  useShowMany,
} from './ShowSheet.tsx';
import type { Sellable } from './SoldForm.tsx';
import { SoldSheet } from './SoldSheet.tsx';
import { collectionOf } from '../collection/words.ts';
import {
  type Filter,
  fits,
  isSeenThere,
  type Line,
  linesOf,
  readFilter,
  search,
  takenDownText,
} from './stock.ts';
import './stock.css';

/** So many lines at once. 5,000 of them would stop an older phone for seconds. */
const STEP = 50;
/** For somebody who comes back from the page of a card. */
let before = { words: '', shown: STEP };

/** The own cards that are not sold, from the copy on this phone, so all of it works without a connection but publishing them. */
export default function Inventory() {
  const shop = useShop();
  const { query } = useAddress();
  const copy = useCopy();
  const waiting = useWaiting();
  const reading = useReading();
  const filter = readFilter(query.get('show'));
  const [first] = useState(() => (cameBack() ? before : { words: '', shown: STEP }));
  const [words, setWords] = useState(first.words);
  const [shown, setShown] = useState(first.shown);
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [selling, setSelling] = useState<Sellable>();
  const [isShowing, setShowing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const isHere = useIsHere();
  useEffect(() => {
    before = { words, shown };
  }, [words, shown]);

  const sellerId = shop?.sellerId ?? '';
  const { show, bulk } = useShowMany(sellerId);
  const wanted = useDeferredValue(words);
  const { items, holds } = copy;
  const minute = Math.floor(now() / 60_000) * 60_000; // a hold can end while the page is open
  const lines = useMemo(
    // Before the phone has said what is sold, a card would be for sale for a moment.
    () => (reading === 'not yet' ? [] : linesOf({ items, holds }, waiting, sellerId, minute)),
    [items, holds, waiting, reading, sellerId, minute],
  );
  const found = useMemo(
    () => search(lines, wanted).filter((line) => fits(line, filter)),
    [lines, wanted, filter],
  );
  const onPhone = Math.min(copy.kept, items.length); // one of them can be sold since then
  const isKnown = reading !== 'not yet' && (copy.loadedAt > 0 || lines.length > 0);

  function choose(next: Filter): void {
    setShown(STEP);
    replace(next === 'all' ? '/inventory' : `/inventory?show=${next}`);
  }
  /** What nobody has sent or sold yet. The rest cannot be published. */
  const mayChoose = ({ item, sale }: Line) => item !== undefined && sale === undefined;
  const all = found.filter(mayChoose).map(({ id }) => id);
  const known = useMemo(() => new Set(items.map(({ id }) => id)), [items]);
  const ids = [...(chosen ?? [])].filter((id) => known.has(id));

  /** With undefined its sheet closes. */
  function tell(next: Outcome | undefined): void {
    if (next === undefined || isHere.current) setOutcome(next);
    else run(() => tellLate(next.way, `${titleOf(next)}.`));
  }
  function say(next: Outcome): void {
    setShowing(false);
    setChosen(undefined);
    if (next.refused.length === 0) toast(outcomeText(next));
    else tell(next);
    if (next.refused.some(({ reason }) => reason === 'not_found')) mustReload();
  }
  async function takeDown() {
    const stay = items.filter((item) => ids.includes(item.id) && isSeenThere(item)).length;
    const seen = takenDownText(ids.length, stay, collectionOf(shop?.role === 'owner'));
    const isSure = await ask({
      title: `Take down ${ids.length} ${ids.length === 1 ? 'card' : 'cards'}?`,
      text: `${seen} They stay in your inventory. Open offers for them end.`,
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
              Publish {ids.length}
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
      <div className="stack narrow stock-page">
        <WorkingFor />
        {reading === 'broken' && <Unreadable />}
        {copy.error !== null &&
          (copy.loadedAt > 0 ? (
            <Old by={copy} />
          ) : (
            <Refused by={{ route: 'GET /v1/items', error: copy.error, reload: copy.reload }} />
          ))}
        <Refused by={bulk} />
        <div className="stock-top">
          <Unsold copy={copy} lines={isKnown && reading === 'done' ? lines : undefined} />
          <Button kind="second" icon="plus" href="/sell">
            Add item
          </Button>
        </div>
        <div className="line">
          {chosen === undefined ? (
            <>
              {isKnown ? <About copy={copy} lines={lines} /> : <p />}
              <span className="row-buttons">
                {isKnown && <IconButton icon="turn" label="Load again" onTap={copy.reload} />}
                {all.length > 0 && <Button onTap={() => setChosen(new Set())}>Select</Button>}
              </span>
            </>
          ) : (
            <>
              <p role="status">
                <b>{ids.length}</b> selected
              </p>
              <span className="row-buttons">
                <Button onTap={() => setChosen(new Set(all))}>Select all {all.length}</Button>
                <Button onTap={() => setChosen(undefined)}>Cancel</Button>
              </span>
            </>
          )}
        </div>
        {!isKnown && copy.error === null && <Loading shapes="rows" onAgain={copy.reload} />}
        {isKnown && found.length === 0 && <Nothing isAll={lines.length === 0} filter={filter} />}
        {found.length > 0 && (
          <ul className="rows stock-list">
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
        {!copy.isWhole && onPhone > 0 && (
          <p className="muted">
            The newest {onPhone.toLocaleString('en-US')} of your cards are on this phone.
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
      <OutcomeSheet outcome={outcome} sellerId={sellerId} onOutcome={tell} />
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
