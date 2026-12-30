'use client';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { SeeMarket } from '../browse/SeeMarket.tsx';
import { ABOUT_ITEMS } from '../../api/about-items.ts';
import type { Answer, ApiError } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { loadChanged } from '../../api/queries.ts';
import { problemsOf, refusalText } from '../../api/refusals.ts';
import { mayPass } from '../../api/repeat.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { useOwn } from '../../kept.ts';
import { loadLater } from '../../later.ts';
import { type Item, putItem, useCopy } from '../../offline/copy.ts';
import type { SaleEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading, Old } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import type { Asked } from '../../api/use-answer.ts';
import { useMe } from '../../person.tsx';
import { replace } from '../../router.tsx';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { formOf, readUnsaved, writeUnsaved } from '../../unsaved.ts';
import { CardOffers } from '../collection/CardOffers.tsx';
import { collectionOf } from '../collection/words.ts';
import { AskForNews } from '../people/AskForNews.tsx';
import { isSeenThere, linesOf } from '../stock/stock.ts';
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
  idsOf,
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
import {
  isAllOurs,
  noteMade,
  noteRefused,
  noteSent,
  partsOnTheWay,
  withoutLater,
} from './own-changes.ts';
import { useOwnList } from './own-list.ts';
import { ShowRefused } from './ShowRefused.tsx';
import { SlabFields } from './SlabFields.tsx';
import { type Begun, conflictOf, useWhich } from './use-which.ts';
import { WhichCard, WhichFields } from './WhichCard.tsx';
import { NOT_FOR_SALE, SEEN_BY, WhoCanSee } from './WhoCanSee.tsx';

type FullItem = Answer<'GET /v1/items/{itemId}'>;
type Visibility = Item['visibility'];
const ITEM = 'GET /v1/items/{itemId}';
const CHANGE = 'PATCH /v1/items/{itemId}';
const REFRESH = { refresh: ABOUT_ITEMS };
const FORM = 'item';
/** What a grader is asked about, and what its answer is compared with. */
const SLAB = ['grader', 'certNumber', 'grade'] as const;

// Comes a moment later: whoever types in a name does not wait for it.
const InSoldPrices = lazy(() =>
  loadLater(async () => ({ default: (await import('../browse/SoldPrices.tsx')).InSoldPrices })),
);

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

type Outcome = { answer: FullItem; error?: undefined } | { answer?: undefined; error: ApiError };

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
  const form = formOf(itemId);
  const [left, setLeft] = useState(() => readUnsaved<Left>(form));
  const path = { itemId };
  const queries = useQueryClient();
  const stockParts = useStockParts();
  const change = useSend(CHANGE, REFRESH);
  const show = useSend(CHANGE, REFRESH);
  const look = useSend(ITEM);
  const remove = useSend('DELETE /v1/items/{itemId}', REFRESH);
  const offers = useOpenOffers();
  const list = useOwnList();
  const me = useMe();
  const shop = me?.sellers.find((one) => one.sellerId === sellerId);
  const isOwner = shop?.role === 'owner';
  /** It is in the own collection, and there is no shop. So nothing on the page is about selling, but the way to it. */
  const isCollector = shop === undefined;
  const theCollection = collectionOf(isOwner);
  const [lastSeenBy, setLastSeenBy] = useOwn<Visibility>('seen-by', 'private');
  /** As it was when this person began to change something. What others save meanwhile must not get lost silently. */
  const [start, setStart] = useState(left?.start);
  const [allTyped, setTyped] = useState(left?.typed ?? {});
  /** They can go on while an answer is on its way. */
  const latest = useRef<Pick<Left, 'typed' | 'which'>>({ typed: allTyped });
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
  const isGone = useRef(false);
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
  // Whether everybody sees it in the collection. What its owner is changing here, the API does not know yet.
  const isAskedNow = isOwner && (isNaming || value.inCollection !== saved.inCollection);
  const isShownThere = isAskedNow
    ? value.inCollection && me?.collection?.isShown === true
    : isSeenThere(item);
  /** What a request without an answer can still change. Until then the old value typed back is something new as well. */
  const onTheWay = partsOnTheWay(itemId, item.version);
  const unlike = (some: Partial<Fields>, other: Fields): Partial<Fields> =>
    Object.fromEntries(
      Object.entries(some).filter(
        ([name, value]) =>
          onTheWay.has(name as keyof Fields) || other[name as keyof Fields] !== value,
      ),
    );
  const changed = { ...without({ visibility }, saved), ...unlike(typed, saved) };
  /** Nobody is changing it here, and it is not an older one than the API has. */
  const isSlabSaved = SLAB.every(
    (name) => !(name in changed) && saved[name] === fieldsOf(item)[name],
  );
  const isDirty = Object.keys(changed).length > 0 || which !== undefined || isMissing;
  const keep = (unsaved: Left | undefined) => writeUnsaved(form, unsaved);
  useEffect(() => {
    latest.current = { typed: allTyped, which: naming.begun };
    if (isGone.current) return keep(undefined);
    const isUntouched = naming.begun === undefined && Object.keys(allTyped).length === 0;
    if (start === undefined && isUntouched) return keep(undefined);
    const from = start ?? item;
    // They sent something, left and came back, and now it has its answer, see accept(). Nobody else has changed the card.
    const own = readUnsaved<Left>(form);
    if (own !== undefined && own.start.version > from.version) {
      goOnWith(own, true);
      if (naming.begun && !own.which) naming.reset();
      return;
    }
    // An older one is no answer: the page has it for a moment longer after meet().
    const isNewer = item.version > from.version;
    // What this phone has sent has arrived without its answer. Then what is typed begins from there.
    const isOurs = isNewer && isAllOurs(itemId, from, item);
    // The card has all of it already, so nothing is unsaved any more.
    const isWhole = naming.begun === undefined || naming.which !== undefined;
    const wanted = isNew ? { visibility: lastSeenBy, ...allTyped } : allTyped;
    const since = isOurs ? item : from;
    const isSettled = !Object.keys(wanted).some((name) => onTheWay.has(name as keyof Fields));
    const isNameSettled = !onTheWay.has('card');
    if (
      isNewer &&
      isWhole &&
      isSettled &&
      isNameSettled &&
      isAllSaved(wanted, naming.which, since, item)
    ) {
      if ((change.error ?? show.error)?.status === 0) toast('Saved.');
      goOnWith();
      if (naming.begun) naming.reset();
      return;
    }
    if (isOurs) {
      goOnWith({ start: item, typed: wanted }, left !== undefined);
      if (naming.which && isNameSettled && isSaved(idsOf(naming.which), item)) naming.reset();
      return;
    }
    // Nobody can do anything about a sold card but fill in its cost.
    const rest = readable(isOver ? costOf(allTyped) : allTyped);
    const which = isOver ? undefined : naming.begun;
    const typed = unlike(rest, fieldsOf(from));
    const isBegun = which !== undefined || Object.keys(typed).length > 0;
    keep(isBegun ? { start: from, typed, which, news, cardNow } : undefined);
  });

  function update(fields: Partial<Fields>): void {
    begin();
    setJustSaved(false);
    setTyped((now) => ({ ...now, ...fields }));
    setNews(new Set([...news].filter((name) => !(name in fields))));
  }
  /**
   * `next`: what stays typed. Otherwise nothing is any more. `isBack`: they have come back to it, so the page says so.
   * `seen`: what was typed when this was decided. A key that was hit in this very moment counts as well.
   */
  function goOnWith(next?: Left, isBack = false, seen = allTyped): void {
    setLeft(isBack ? next : undefined);
    setStart(next?.start);
    setTyped((now) => ({ ...next?.typed, ...without(now, seen) }));
    setNews(new Set());
    setCardNow(undefined);
    setMet(false);
    keep(next); // they may have left the page meanwhile
  }
  /** false: they have chosen another card since. */
  const isAsSent = (begun: Begun | undefined) =>
    JSON.stringify(begun) === JSON.stringify(naming.begun);
  /**
   * The page shows the answer of the API now. Only what was `sent` is done, unless they have typed something else there
   * since, or another request can still change it. All the rest stays typed, and so does what is `next`. The card that
   * they have chosen, too, unless it `isNamed`.
   */
  async function accept(
    answer: FullItem,
    sent: Partial<Fields>,
    { next = {}, isNamed = false }: { next?: Partial<Fields> | undefined; isNamed?: boolean } = {},
  ): Promise<void> {
    const start = shortOf(answer);
    queries.setQueryData([ITEM, { path }], answer);
    // They may have left the page, come back and typed more there.
    const meanwhile = isHere.current ? latest.current : readUnsaved<Left>(form);
    const now = meanwhile?.typed ?? {};
    const open = partsOnTheWay(itemId, answer.version);
    const isOpen = (name: string) => open.has(name as keyof Fields);
    const isDone = (name: string) =>
      name in sent && !isOpen(name) && now[name as keyof Fields] === allTyped[name as keyof Fields];
    // What they have thrown away there does not come back.
    const isWanted = (name: string) => isHere.current || name in now || !(name in allTyped);
    const has = fieldsOf(start);
    const typed: Partial<Fields> = Object.fromEntries(
      [
        ...Object.entries(next).filter(([name]) => isWanted(name)),
        ...Object.entries(now).filter(([name]) => !isDone(name)),
      ].filter(([name, value]) => isOpen(name) || has[name as keyof Fields] !== value),
    );
    const isCardDone = isNamed && !open.has('card') && isAsSent(meanwhile?.which);
    const begun = isCardDone ? undefined : meanwhile?.which;
    const isMore = begun !== undefined || Object.keys(typed).length > 0;
    goOnWith(isMore ? { start, typed, which: begun } : undefined, false, latest.current.typed);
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
  /** Whether a colleague has changed something that is typed or chosen here and not saved. They have to see that first. */
  function isAboutTyped(before: Item | FullItem, after: FullItem): boolean {
    const now = isHere.current ? latest.current : readUnsaved<Left>(form);
    const [old, present] = [fieldsOf(before), fieldsOf(after)];
    const isOther =
      after.card?.id !== before.card?.id || after.sealedProduct?.id !== before.sealedProduct?.id;
    const isChosen = which !== undefined && !isSaved(idsOf(which), shortOf(after));
    return changedMeanwhile(now?.typed ?? {}, old, present).size > 0 || (isOther && isChosen);
  }
  async function send(
    by: typeof change,
    body: NonNullable<ReturnType<typeof changeOf>>,
    from: Item | FullItem,
    before?: number,
  ): Promise<Outcome> {
    const { version } = from;
    setSent(body);
    const sent = noteSent(itemId, version, body, before);
    const { answer, error } = await by.send({ path, body: { ...body, version } });
    if (answer !== undefined) {
      sent.state = 'over';
      noteMade(itemId, answer.version);
      return { answer };
    }
    if (error.code !== 'version_conflict') {
      if (mayPass(error)) sent.state = 'lost';
      else noteRefused(itemId, sent);
      return { error };
    }
    const { answer: latest, error: unknown } = await look.send({ path });
    sent.state = 'over'; // what follows is a request of its own
    if (latest === undefined) return { error: unknown };
    const isOurs = isAllOurs(itemId, from, latest);
    // The answer to an earlier try got lost, or a colleague wanted the same.
    if (isSaved(body, shortOf(latest)) && (isOurs || !isAboutTyped(from, latest))) {
      return { answer: latest };
    }
    if (isOurs) {
      const rest = withoutLater(itemId, sent);
      if (Object.keys(rest).length === 0) return { answer: latest };
      return send(by, rest, latest, sent.order);
    }
    meet(latest);
    return { error };
  }
  /** On the page: why the API has refused it stands there. */
  async function showIt(
    from: Item | FullItem,
    wanted: Partial<Fields>,
    isNamed = false,
  ): Promise<Outcome> {
    const outcome = await send(show, wanted, from);
    if (outcome.answer !== undefined) await accept(outcome.answer, wanted, { isNamed });
    return outcome;
  }
  /** For whoever is on another page by now. They believe that it worked. */
  async function tellLate(title: string, error: ApiError): Promise<void> {
    if (isHere.current) return;
    const { line1 } = cardName(item);
    const isMet = error.code === 'version_conflict';
    await choose({
      title,
      text: isMet
        ? `Somebody on your team changed ${line1} at the same moment. Open the card and look at it.`
        : `${line1}: ${refusalText(CHANGE, error).text}`,
      options: [{ value: 'ok', label: 'All right' }],
    });
  }
  /** On the page of another card "it" would be that one. `one`: the card with the name that it has by now. */
  const it = (one: Item | FullItem) => (isHere.current ? 'it' : cardName(one).line1);
  /** Of a card that is not for sale any more, and that everybody still sees. */
  const stillThere = (one: FullItem) =>
    `${isHere.current ? 'It' : cardName(one).line1} is not for sale any more. Everyone still sees it in ${theCollection}.`;
  /** What else somebody has typed is not saved with it, and stays. */
  async function takeDown(): Promise<void> {
    const down = { visibility: 'private' } as const;
    setTakingDown(true);
    try {
      if (!(await offers.mayEnd(base, down, 'Take it down'))) return;
      const { answer, error } = await showIt(base, down);
      if (error) return await tellLate('It was not taken down', error);
      let last = answer;
      // Whoever wants nobody to see it any more has only done half of that.
      if (answer.isShownInCollection && isOwner && isHere.current) {
        const isOut = await ask({
          title: `Take it out of ${theCollection} too?`,
          text: stillThere(answer),
          yes: 'Take it out',
          no: 'Leave it there',
        });
        const out = isOut ? await showIt(answer, { inCollection: false }) : undefined;
        if (out?.error) return await tellLate(`It is still in ${theCollection}`, out.error);
        last = out?.answer ?? answer;
      }
      toast(last.isShownInCollection ? stillThere(last) : `Only your shop sees ${it(last)} now.`);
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
    if (isBusy || isTakingDown || offers.isLooking || isUnreadable || isMissing) return;
    if ('priceCents' in changed && value.priceCents === 0 && !(await isFree())) return;
    const showing = showingOf(changed);
    // While it is not for sale, an offer for it can only be one that ends when it leaves the collection.
    const isTakenOut = changed.inCollection === false && base.visibility === 'private';
    const ending = { ...showing, ...(isTakenOut && { inCollection: false }) };
    const mayEnd = Object.keys(ending).length > 0;
    if (mayEnd && !(await offers.mayEnd(base, ending, 'Save it'))) return;
    setBusy(true);
    try {
      const body = changeOf(changed, which, base);
      let present: Item | FullItem = base;
      if (body !== undefined) {
        const { answer, error } = await send(change, body, base);
        if (error) return await tellLate('It was not saved', error);
        const isOpenStill = partsOnTheWay(itemId, answer.version).has('card');
        if (!isLocked && !isOpenStill && isAsSent(latest.current.which)) naming.reset();
        await accept(answer, without(changed, showing ?? {}), { next: showing, isNamed });
        present = answer;
      }
      const shown = showing && (await showIt(present, showing, isNamed));
      if (shown?.error) return await tellLate('It was not saved', shown.error);
      // For the next new card.
      if (showing?.visibility !== undefined) setLastSeenBy(showing.visibility);
      toast(
        showing?.visibility === undefined
          ? 'Saved.'
          : showing.visibility === 'private'
            ? shown?.answer?.isShownInCollection
              ? `Saved. ${stillThere(shown.answer)}`
              : `Saved. Only your shop sees ${it(present)}.`
            : `Saved. Everyone sees ${it(present)} now.`,
      );
      if (toNext === undefined) setJustSaved(true);
      else if (isHere.current) replace(`${list}/${toNext}`);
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
    if (name === 'visibility') {
      return saved.visibility === 'private' && isShownThere
        ? NOT_FOR_SALE
        : SEEN_BY[saved.visibility];
    }
    if (typeof text === 'number') return money(text);
    return text === '' || text === null ? 'empty' : String(text);
  };
  /** The card with the same slab that we have taken down. */
  const otherDown =
    change.error?.code === 'removed'
      ? change.error.details?.find(({ path }) => path === '/itemId')?.issue
      : undefined;
  const submit = {
    isSubmit: FORM,
    isBusy: isBusy || offers.isLooking,
    needsConnection: true,
  } as const;

  return (
    <Frame
      title="My card"
      back={list}
      icons={
        !isLocked && (
          <ItemMenu
            item={item}
            remove={remove}
            onTakeDown={takeDown}
            onGone={() => (isGone.current = true)}
            list={list}
          />
        )
      }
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
          !isCollector &&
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
        <ItemNotes item={item} sale={sale} isOwner={isOwner} isCollector={isCollector} />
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
        {/* While nobody else can see a card that was typed in, there is no page about it. */}
        {!isCollector && item.visibility !== 'private' && <SeeMarket item={item} />}
        <Form id={FORM} onSend={save} error={change.error ? change.error : tries}>
          {!isLocked && <WhichFields state={naming} error={change.error} isTried={tries > 0} />}
          {isLocked ? (
            !isCollector && (
              <p>
                Your price: <b>{base.priceCents === null ? 'Ask me' : money(base.priceCents)}</b>
              </p>
            )
          ) : (
            <>
              {!base.sealedProduct && (
                <div ref={number} className="stack">
                  <SlabFields
                    value={value}
                    onChange={update}
                    problems={problems}
                    now={nowText}
                    savedAs={isSlabSaved && !isCollector ? itemId : undefined}
                  />
                </div>
              )}
              {!isCollector && (
                <MoneyField
                  label="Asking price"
                  hint="Empty: buyers see “Ask me”"
                  cents={value.priceCents}
                  onCents={(priceCents) => update({ priceCents })}
                  problem={problems('/priceCents')}
                  now={nowText('priceCents')}
                />
              )}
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
          {!isLocked && !isCollector && (
            <WhoCanSee
              sellerId={sellerId}
              value={visibility}
              onValue={(seenBy) => update({ visibility: seenBy })}
              ships={value.ships}
              onShips={(ships) => update({ ships })}
              shownIn={isShownThere ? (isOwner ? 'my collection' : theCollection) : undefined}
              now={nowText('visibility')}
            />
          )}
          {!isOwner && !isCollector && isShownThere && (
            <p className="muted">
              Everyone sees it in {theCollection}, also when it is not for sale.
            </p>
          )}
          {!isLocked && isOwner && (
            <Switch
              label="Show it in my collection"
              hint={
                me?.collection?.isShown
                  ? 'Everyone sees your collection. It shows no price.'
                  : 'Only you see your collection at the moment.'
              }
              isOn={value.inCollection}
              onChange={(inCollection) => update({ inCollection })}
            />
          )}
          {isOpen(change) &&
            (otherDown === undefined ? (
              <Refused by={change} />
            ) : (
              <Note
                kind="bad"
                text="We have taken down another card with this number, so this one cannot be shown either."
                action={{ label: 'See why', href: `${list}/${otherDown}` }}
              />
            ))}
          <Refused by={look} />
          {isOpen(show) && (
            <ShowRefused
              by={show}
              isOwner={isOwner}
              onAlone={async () => {
                const { error } = await showIt(base, { visibility, ships: false });
                if (error) await tellLate('It is not shown', error);
              }}
            />
          )}
        </Form>
        {item.card &&
          (item.slab?.grade === null ? (
            !isLocked && <p className="muted">Choose the grade, then we show what it sold for.</p>
          ) : (
            <SoldPanel item={item} />
          ))}
        <ItemPhotos
          item={item}
          photos={full?.photos}
          error={asked.error}
          isLocked={isLocked}
          onReload={asked.reload}
          onNumber={() => number.current?.querySelector('input')?.focus()}
        />
        {(isOwner || isCollector) &&
          !isLocked &&
          item.inCollection &&
          item.visibility === 'private' &&
          item.removal === null && <CardOffers item={item} />}
        {isCollector && !isLocked && item.removal === null && (
          <SellIt itemId={itemId} isShownThere={isShownThere} />
        )}
        {isJustSaved && !isCollector && <AskForNews after="item" />}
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

/** Its place is there from the start, so the photos below it stay where they are when the rest arrives. */
function SoldPanel({ item: { id: itemId, card, slab } }: { item: Item }) {
  const queries = useQueryClient();
  const [isOpen, setOpen] = useState(false);
  // The prices are those of the saved card and grade. A colleague can change these on another phone.
  useEffect(() => {
    run(() => loadChanged(queries, ['GET /v1/items/{itemId}/comps']));
  }, [queries, card?.id, slab?.grader, slab?.grade]);
  return (
    <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <h2>Sold prices</h2>
      </summary>
      <Suspense fallback={isOpen && <Loading />}>
        <InSoldPrices itemId={itemId} isOpen={isOpen} />
      </Suspense>
    </details>
  );
}

/** From the collection to a shop. All cards come along, and their owner then says who can see this one. */
function SellIt({ itemId, isShownThere }: { itemId: string; isShownThere: boolean }) {
  const open = useSend('POST /v1/seller', { refresh: ['GET /v1/me'] });
  async function begin(): Promise<void> {
    const isSure = await ask({
      title: 'Open your shop?',
      text: 'It is free, and your collection stays as it is. Then you choose a price for this card and who can see it.',
      yes: 'Open my shop',
      no: 'Not now',
    });
    if (!isSure) return;
    const { error } = await open.send({});
    // The answer to an earlier try can have got lost.
    if (error === undefined || error.code === 'seller_exists') replace(`/inventory/${itemId}`);
  }
  return (
    <section className="panel stack tight" aria-label="Sell this card">
      <p>
        {isShownThere ? 'Everyone sees this card in your collection.' : 'Only you see this card.'}{' '}
        It is not for sale.
      </p>
      {open.error?.code !== 'seller_exists' && <Refused by={open} />}
      <Button kind="second" isBusy={open.isSending} onTap={begin} needsConnection>
        Sell this card
      </Button>
    </section>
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
