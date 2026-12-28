'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { useOwn } from '../../kept.ts';
import { type Item, putItem, useCopy } from '../../offline/copy.ts';
import type { SaleEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Old } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import type { Asked } from '../../api/use-answer.ts';
import { useMe } from '../../person.tsx';
import { replace } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { readUnsaved, writeUnsaved } from '../../unsaved.ts';
import { AskForNews } from '../people/PhoneNews.tsx';
import { linesOf } from '../stock/stock.ts';
import './capture.css';
import { CostField } from './CostField.tsx';
import { isFree } from './free.ts';
import {
  badgeOf,
  changedMeanwhile,
  changeOf,
  costOf,
  type Fields,
  fieldsOf,
  isAllSaved,
  isSaved,
  readable,
  showingOf,
  without,
} from './item-draft.ts';
import { ItemMenu } from './ItemMenu.tsx';
import { ItemNotes } from './ItemNotes.tsx';
import { ItemPhotos, PHOTOS } from './ItemPhotos.tsx';
import { useStockParts } from './later-parts.ts';
import { useOpenOffers } from './open-offers.ts';
import { ShowRefused } from './ShowRefused.tsx';
import { SlabFields } from './SlabFields.tsx';
import { type Begun, conflictOf, useWhich } from './use-which.ts';
import { WhichCard, WhichFields } from './WhichCard.tsx';
import { SEEN_BY, WhoCanSee } from './WhoCanSee.tsx';

type FullItem = Answer<'GET /v1/items/{itemId}'>;
type Visibility = Item['visibility'];
const ITEM = 'GET /v1/items/{itemId}';
const CHANGE = 'PATCH /v1/items/{itemId}';
const REFRESH = { refresh: ABOUT_ITEMS };
const FORM = 'item';

/** As the copy on this phone has it. */
export const shortOf = (item: FullItem): Item => ({
  ...item,
  photos: item.photos.map((photo) => ({
    ...photo,
    thumbnail: photo.kind === 'front' ? (photo.links?.thumbnail ?? null) : null,
  })),
});

interface ItemFormProps {
  /** From the API, or from the copy on this phone while there is no connection. */
  item: Item;
  full: FullItem | undefined;
  asked: Asked<FullItem>;
  /** It is sold on this phone, and the API does not know that yet. */
  sale: SaleEntry | undefined;
}

/** What somebody has typed and not saved. */
interface Left {
  start: Item;
  typed: Partial<Fields>;
  which?: Begun | undefined;
  news?: ReadonlySet<keyof Fields>;
  cardNow?: string | undefined;
}

/** Everything about one own card. */
export function ItemForm({ item, full, asked, sale }: ItemFormProps) {
  const { id: itemId, sellerId } = item;
  const form = `item ${itemId}`;
  const [left, setLeft] = useState(() => readUnsaved<Left>(form));
  const path = { itemId };
  const queries = useQueryClient();
  const stockParts = useStockParts();
  const change = useSend(CHANGE, REFRESH);
  const show = useSend(CHANGE, REFRESH);
  const look = useSend(ITEM);
  const remove = useSend('DELETE /v1/items/{itemId}', REFRESH);
  const offers = useOpenOffers();
  const isOwner = useMe()?.sellers.find((one) => one.sellerId === sellerId)?.role === 'owner';
  const [lastSeenBy, setLastSeenBy] = useOwn<Visibility>('seen-by', 'private');
  /** As it was when this person began to change something. What others save meanwhile must not get lost silently. */
  const [start, setStart] = useState(left?.start);
  const [allTyped, setTyped] = useState(left?.typed ?? {});
  /** They can go on typing while an answer is on its way. */
  const latest = useRef(allTyped);
  const [news, setNews] = useState<ReadonlySet<keyof Fields>>(left?.news ?? new Set());
  /** Somebody else has given it another name meanwhile. */
  const [cardNow, setCardNow] = useState(left?.cardNow);
  const [tries, setTries] = useState(0);
  const [isBusy, setBusy] = useState(false);
  const [isTakingDown, setTakingDown] = useState(false);
  const [isJustSaved, setJustSaved] = useState(false);
  const [isSelling, setSelling] = useState(false);
  /** What was sent last. */
  const [sent, setSent] = useState<Parameters<typeof isSaved>[0]>({});
  /** Somebody else was quicker, and nothing was saved here since. */
  const [hasMet, setMet] = useState(false);
  const goesOn = useRef(false);
  const isHere = useIsHere();
  const number = useRef<HTMLDivElement>(null);
  const copy = useCopy();
  const next = useNextUnnamed(item);

  // A buyer can get it while somebody types. Then only its cost can be saved, and the rest waits until the hold is over.
  const isLocked = sale !== undefined || item.saleState !== 'available';
  const isOver = isLocked && item.saleState !== 'reserved' && sale === undefined;
  const base = isLocked ? item : (start ?? item);
  const begin = () => setStart((present) => present ?? item);
  const naming = useWhich(base, 'search', begin, left?.which);
  const which = isLocked ? undefined : naming.which;
  const isMissing = !isLocked && naming.isMissing;
  const typed = isLocked ? costOf(allTyped) : allTyped;
  const saved = fieldsOf(base);
  const isUnnamed = base.card === null && base.sealedProduct === null;
  const isNaming = isUnnamed && which !== undefined;
  const isNew = isNaming && base.visibility === 'private';
  const visibility = typed.visibility ?? (isNew ? lastSeenBy : base.visibility);
  const value: Fields = { ...saved, ...typed, visibility };
  const changed = without({ ...typed, visibility }, saved);
  const isDirty = Object.keys(changed).length > 0 || which !== undefined || isMissing;
  const keep = (unsaved: Left | undefined) => writeUnsaved(form, unsaved);
  useEffect(() => {
    latest.current = allTyped;
    if (start === undefined && naming.begun === undefined) return keep(undefined);
    const from = start ?? item;
    // They sent something, left and came back, and now it has its answer, see accept(). Nobody else has changed the card.
    const own = readUnsaved<Left>(form);
    if (own !== undefined && own.start.version > from.version) {
      goOnWith(own, true);
      if (naming.begun && !own.which) naming.reset();
      return;
    }
    // The card has all of it already, for example because an answer got lost. Then nothing is unsaved any more.
    const isWhole = naming.begun === undefined || naming.which !== undefined;
    const wanted = isNew ? { visibility: lastSeenBy, ...allTyped } : allTyped;
    // An older one is no answer: the page has it for a moment longer after meet().
    if (item.version > from.version && isWhole && isAllSaved(wanted, naming.which, from, item)) {
      if ((change.error ?? show.error)?.status === 0) toast('Saved.');
      goOnWith();
      if (naming.begun) naming.reset();
      return;
    }
    const [which, typed] = [naming.begun, without(readable(allTyped), fieldsOf(from))];
    const isBegun = which !== undefined || Object.keys(typed).length > 0;
    keep(isBegun ? { start: from, typed, which, news, cardNow } : undefined);
  });

  function update(fields: Partial<Fields>): void {
    begin();
    setJustSaved(false);
    setTyped({ ...allTyped, ...fields });
    setNews(new Set([...news].filter((name) => !(name in fields))));
  }
  /** `next`: what stays typed. Otherwise nothing is any more. `isBack`: they have come back to it, so the page says so. */
  function goOnWith(next?: Left, isBack = false): void {
    setLeft(isBack ? next : undefined);
    setStart(next?.start);
    setTyped(next?.typed ?? {});
    setNews(new Set());
    setCardNow(undefined);
    setMet(false);
    keep(next); // they may have left the page meanwhile
  }
  /**
   * The page shows the answer of the API now. `left` stays typed, and so does what they have typed meanwhile. The card
   * that they have chosen, too, unless it `isNamed` now.
   */
  async function accept(
    answer: FullItem,
    left: Partial<Fields> = {},
    isNamed = false,
  ): Promise<void> {
    const start = shortOf(answer);
    queries.setQueryData([ITEM, { path }], answer);
    // They may have left the page, come back and typed more there.
    const meanwhile = isHere.current
      ? { typed: latest.current, which: isNamed ? undefined : naming.begun }
      : readUnsaved<Left>(form);
    const typed = without(
      { ...left, ...without(meanwhile?.typed ?? {}, allTyped) },
      fieldsOf(start),
    );
    const isSame = JSON.stringify(meanwhile?.which) === JSON.stringify(naming.begun);
    const begun = isNamed && isSame ? undefined : meanwhile?.which;
    const isMore = begun !== undefined || Object.keys(typed).length > 0;
    goOnWith(isMore ? { start, typed, which: begun } : undefined);
    await putItem(answer);
  }
  /** Somebody else was quicker. What was typed stays, and the person sees both. */
  function meet(latest: FullItem): void {
    const after = shortOf(latest);
    queries.setQueryData([ITEM, { path }], latest);
    setNews(changedMeanwhile(changed, saved, fieldsOf(after)));
    const isOther =
      after.card?.id !== base.card?.id || after.sealedProduct?.id !== base.sealedProduct?.id;
    if (which && isOther) setCardNow(cardName(after).spoken);
    setMet(true);
    setStart(after);
  }
  async function send(
    by: typeof change,
    body: NonNullable<ReturnType<typeof changeOf>>,
    version: number,
  ): Promise<FullItem | undefined> {
    setSent(body);
    const { answer, error } = await by.send({ path, body: { ...body, version } });
    if (error?.code !== 'version_conflict') return answer;
    const { answer: latest } = await look.send({ path });
    if (latest === undefined) return undefined;
    // The answer to an earlier try got lost, and the one who was quicker was this phone.
    if (isSaved(body, shortOf(latest))) return latest;
    meet(latest);
    return undefined;
  }
  /** false: the API has refused it, and the page says why. */
  async function showIt(
    { version }: Pick<Item, 'version'>,
    wanted: Partial<Fields>,
    left?: Partial<Fields>,
    isNamed = false,
  ): Promise<boolean> {
    const answer = await send(show, wanted, version);
    if (answer !== undefined) await accept(answer, left, isNamed);
    return answer !== undefined;
  }
  /** On the page of another card "it" would be that one. `one`: the card with the name that it has by now. */
  const it = (one: Item | FullItem) => (isHere.current ? 'it' : cardName(one).line1);
  /** What else somebody has typed is not saved with it, and stays. */
  async function takeDown(): Promise<void> {
    const down = { visibility: 'private' } as const;
    const { visibility: _visibility, ...left } = typed;
    setTakingDown(true);
    try {
      if (!(await offers.mayEnd(base, down, 'Take it down'))) return;
      if (await showIt(base, down, left)) toast(`Only your shop sees ${it(item)} now.`);
    } finally {
      setTakingDown(false);
    }
  }

  async function save(): Promise<void> {
    const isNamed = which !== undefined;
    const toNext = goesOn.current ? next : undefined;
    goesOn.current = false;
    setTries(tries + 1);
    const isUnreadable = value.priceCents === undefined || value.costCents === undefined;
    if (isBusy || offers.isLooking || isUnreadable || isMissing) return;
    if ('priceCents' in changed && value.priceCents === 0 && !(await isFree())) return;
    const showing = showingOf(changed, base);
    if (showing && !(await offers.mayEnd(base, showing, 'Save it'))) return;
    setBusy(true);
    try {
      const body = changeOf(changed, which, base);
      let present: Item | FullItem = base;
      if (body !== undefined) {
        const answer = await send(change, body, base.version);
        if (answer === undefined) return;
        // Of a card on hold only the cost was saved.
        const { costCents: _costCents, ...others } = allTyped;
        if (!isLocked) naming.reset();
        await accept(answer, isLocked ? others : showing, isNamed);
        present = answer;
      }
      if (showing && !(await showIt(present, showing, {}, isNamed))) return;
      // For the next new card.
      if (showing?.visibility !== undefined) setLastSeenBy(showing.visibility);
      toast(
        showing?.visibility === undefined
          ? 'Saved.'
          : showing.visibility === 'private'
            ? `Saved. Only your shop sees ${it(present)}.`
            : `Saved. Everyone sees ${it(present)} now.`,
      );
      if (toNext === undefined) setJustSaved(true);
      else if (isHere.current) replace(`/inventory/${toNext}`);
    } finally {
      setBusy(false);
    }
  }

  const problems = problemsOf(change.error);
  /** Whether a refusal still says something. */
  const isOpen = ({ error }: typeof change): boolean => {
    // Its answer got lost, and the card shows that it has arrived.
    if (error?.status === 0 && isSaved(sent, item)) return false;
    // Or it was this phone that had been quicker, see send().
    if (error?.code === 'version_conflict') return hasMet;
    if (error?.code === 'not_available') return isLocked;
    // The fields ask about it, and the person has answered.
    return error?.code !== 'catalog_conflict' || conflictOf(error, naming) === undefined;
  };
  const nowText = (name: keyof Fields): string | undefined => {
    if (!news.has(name)) return undefined;
    const text = saved[name];
    if (name === 'visibility') return SEEN_BY[saved.visibility];
    if (typeof text === 'number') return money(text);
    return text === '' || text === null ? 'empty' : String(text);
  };
  const submit = {
    isSubmit: FORM,
    isBusy: isBusy || offers.isLooking,
    needsConnection: true,
  } as const;

  return (
    <Frame
      title="My card"
      back="/inventory"
      icons={!isLocked && <ItemMenu item={item} remove={remove} onTakeDown={takeDown} />}
      bar={
        isTakingDown || remove.isSending ? (
          // The menu is closed by now, and here everybody sees that it goes on.
          <Button
            kind="main"
            isBusy={offers.isLooking || show.isSending || look.isSending || remove.isSending}
          >
            {isTakingDown ? 'Take it down' : 'Delete'}
          </Button>
        ) : isDirty ? (
          isNaming && next !== undefined ? (
            <>
              <Button kind="main" {...submit} onTap={() => (goesOn.current = true)}>
                Save, and the next one
              </Button>
              <Button kind="second" {...submit} onTap={() => (goesOn.current = false)}>
                Save
              </Button>
            </>
          ) : (
            <Button kind="main" {...submit}>
              Save
            </Button>
          )
        ) : (
          !isOver &&
          !sale && (
            <Button kind="main" onTap={() => setSelling(true)}>
              Sold
            </Button>
          )
        )
      }
    >
      <div className="stack narrow">
        {asked.error !== null && (
          <Old by={{ ...asked, loadedAt: asked.loadedAt || copy.loadedAt }} />
        )}
        {left && isDirty && tries === 0 && (
          <Note
            kind="info"
            text="Not saved yet."
            action={{
              label: 'Undo my changes',
              onTap: () => {
                goOnWith();
                naming.reset();
              },
            }}
          />
        )}
        <ItemNotes item={item} sale={sale} isOwner={isOwner} />
        <WhichCard
          state={naming}
          item={item}
          slab={badgeOf(value)}
          isLocked={isLocked}
          now={cardNow}
        >
          {full && (
            <Button
              icon="camera"
              onTap={() =>
                document.querySelector(`#${PHOTOS}`)?.scrollIntoView({ block: 'center' })
              }
            >
              Photos ({full.photos.filter(({ status }) => status !== 'waiting').length})
            </Button>
          )}
        </WhichCard>
        <Form id={FORM} onSend={save} error={change.error ? change.error : tries}>
          {!isLocked && <WhichFields state={naming} error={change.error} isTried={tries > 0} />}
          {isLocked ? (
            <p>
              Your price: <b>{base.priceCents === null ? 'Ask me' : money(base.priceCents)}</b>
            </p>
          ) : (
            <>
              {!base.sealedProduct && (
                <div ref={number} className="stack">
                  <SlabFields value={value} onChange={update} problems={problems} now={nowText} />
                </div>
              )}
              <MoneyField
                label="Asking price"
                hint="Empty: buyers see “Ask me”"
                cents={value.priceCents}
                onCents={(priceCents) => update({ priceCents })}
                problem={problems('/priceCents')}
                now={nowText('priceCents')}
              />
            </>
          )}
          {isOwner && (
            <CostField
              key={item.costCents ?? 'none'} // a new one is hidden as soon as it is saved
              isHidden={[item.costCents, left?.typed.costCents].some(Number.isInteger)}
              cents={value.costCents}
              onCents={(costCents) => update({ costCents })}
              problem={problems('/costCents')}
              now={nowText('costCents')}
            />
          )}
          {!isLocked && (
            <WhoCanSee
              sellerId={sellerId}
              value={visibility}
              onValue={(seenBy) => update({ visibility: seenBy })}
              ships={value.ships}
              onShips={(ships) => update({ ships })}
              now={nowText('visibility')}
            />
          )}
          {isOpen(change) && <Refused by={change} />}
          <Refused by={look} />
          {isOpen(show) && (
            <ShowRefused
              by={show}
              isOwner={isOwner}
              onAlone={() => showIt(base, { visibility, ships: false })}
            />
          )}
        </Form>
        <ItemPhotos
          item={item}
          photos={full?.photos}
          error={asked.error}
          isLocked={isLocked}
          onReload={asked.reload}
          onNumber={() => number.current?.querySelector('input')?.focus()}
        />
        {isJustSaved && <AskForNews after="item" />}
      </div>
      {isSelling && stockParts && (
        <stockParts.SoldSheet
          sold={{
            item: { itemId },
            sellerId,
            name: item,
            photo: item.photos.find(({ thumbnail }) => thumbnail !== null)?.thumbnail ?? null,
            priceCents: item.priceCents,
          }}
          isOpen
          onClose={() => setSelling(false)}
        />
      )}
    </Frame>
  );
}

/** The id of the next own card that has no name yet, in the order of the inventory. */
function useNextUnnamed({ id, sellerId }: Item): string | undefined {
  const copy = useCopy();
  const waiting = useWaiting();
  const lines = linesOf(copy, waiting, sellerId, now());
  const at = lines.findIndex((line) => line.id === id);
  if (at === -1) return undefined; // of another shop of this person
  const others = [...lines.slice(at + 1), ...lines.slice(0, at)];
  return others.find((line) => line.isUnnamed && line.item !== undefined && !line.sale)?.id;
}
