'use client';
import { type Grader, GRADERS, printedUpc } from '@app/domain';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

import { now } from '../../api/clock.ts';
import { createAcceptor, gradersOf, type Scanned } from '../../capture/accept.ts';
import { useCamera } from '../../capture/camera.ts';
import { keepItem } from '../../capture/keep.ts';
import { peek, take as takePassedOn } from '../../capture/passed-on.ts';
import { readPhoto } from '../../capture/read-photo.ts';
import { useReader } from '../../capture/reader.ts';
import { useIsHere } from '../../here.ts';
import { useOwn } from '../../kept.ts';
import { useCopy } from '../../offline/copy.ts';
import type { AddEntry } from '../../offline/entries.ts';
import { useWaiting, whenDone } from '../../offline/waiting.ts';
import { Button, IconButton, useIsOffline } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { type Shop, usePayments, useShop } from '../../person.tsx';
import { Link, replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';
import { useUnsavedChoice } from '../../unsaved.ts';
import { type Line, linesOf } from '../stock/stock.ts';
import { Amounts } from './Amounts.tsx';
import { BoxPart } from './BoxPart.tsx';
import './capture.css';
import { isFree } from './free.ts';
import { Looking } from './Looking.tsx';
import { amountsOf, type Draft, EMPTY_DRAFT, lineOfSlab, newItems } from './new-item.ts';
import { usePhotoParts, useStockParts } from './later-parts.ts';
import type { Photographed } from './PhotoSheet.tsx';
import { Grade, HaveIt } from './SlabPart.tsx';
import { Graders, TypeNumber } from './TypeNumber.tsx';
import { type Box, useBox } from './use-box.ts';
import { useCodes } from './use-codes.ts';
import { useElsewhere } from './use-elsewhere.ts';
import { Viewfinder } from './Viewfinder.tsx';

const TITLES = { slab: 'Scan slabs', box: 'Scan boxes' };

/** One slab or box after the other: its code, its price, next. All of it works without a connection. */
export default function Scan() {
  const shop = useShop();
  const what = useAddress().query.get('what') === 'box' ? 'box' : 'slab';
  if (shop !== undefined) return <Scanner key={what} what={what} shop={shop} />;
  return (
    <Frame title={TITLES[what]} back="/sell">
      <Empty text="Open your shop first. It is free.">
        <Button kind="main" href="/sell">
          Open my shop
        </Button>
      </Empty>
    </Frame>
  );
}

function Scanner({ what, shop }: { what: Scanned['what']; shop: Shop }) {
  const { sellerId, role } = shop;
  const camera = useCamera();
  const reader = useReader();
  const [acceptor] = useState(createAcceptor);
  const video = useRef<HTMLVideoElement>(null);
  const photoParts = usePhotoParts();
  const stockParts = useStockParts();
  const copy = useCopy();
  const waiting = useWaiting();
  const isOffline = useIsOffline();
  const payments = usePayments();
  const [ships] = useOwn('ships', false);
  const [asksCost, setAsksCost] = useOwn('asks-cost', false);
  /** Of the slabs on this table. It stays until somebody leaves the page. */
  const [grader, setGrader] = useState<Grader>();
  /** One that was looked up before. It opens by itself only here, while nothing else can be open yet. */
  const [passedOn] = useState<Scanned | undefined>(() => {
    const slab = what === 'slab' ? peek() : undefined;
    return slab && { what: 'slab', ...slab };
  });
  const [open, setOpen] = useState(passedOn);
  /** It is in the inventory already, as this phone knows it. */
  const [known, setKnown] = useState<Line>();
  /** They want to add it all the same. */
  const [isAgain, setAgain] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [added, setAdded] = useState<readonly AddEntry[]>([]);
  const [isTyping, setTyping] = useState(false);
  /** The camera of the phone has taken it, and its code is not read yet. Whoever types the number drops it. */
  const [photo, setPhoto] = useState<File>();
  const [selling, setSelling] = useState<Line>();
  const [photosOf, setPhotosOf] = useState<Photographed>();
  const [problem, setProblem] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const isHere = useIsHere();
  useUnsavedChoice(open !== undefined || added.length > 0 || photo !== undefined);
  const found = useBox(open?.what === 'box' ? open.upc : undefined, sellerId);
  const box: Box = draft.box
    ? {
        state: 'known',
        name: cardName({ sealedProduct: draft.box }).spoken,
        body: { sealedProduct: draft.box },
      }
    : found;
  const hasCost = role === 'owner' && asksCost;
  const elsewhere = useElsewhere(known === undefined ? open : undefined, sellerId);

  useLayoutEffect(() => {
    if (passedOn) takePassedOn(); // before anybody sees it, so that it never comes back when the page loads again
  }, [passedOn]);
  const start = useEffectEvent(() => {
    // Whoever has tapped on "Scan a slab" wants the camera. Whoever has loaded this page again is asked first. For one that
    // was looked up before nobody needs it, until that is dealt with.
    if (!passedOn && navigator.userActivation?.isActive) camera.open();
  });
  useEffect(() => start(), []);

  const findKnown = (scanned: Scanned) =>
    scanned.what === 'slab' && scanned.grader
      ? lineOfSlab(linesOf(copy, waiting, sellerId, now()), scanned.grader, scanned.certNumber)
      : undefined;
  const [seenAt, setSeenAt] = useState<number>();
  if (seenAt !== copy.loadedAt) {
    // After signing in, a slab can be here sooner than the cards of the shop. What is typed by then stays.
    setSeenAt(copy.loadedAt);
    if (open && known === undefined && draft === EMPTY_DRAFT) setKnown(findKnown(open));
  }
  function show(scanned: Scanned): void {
    navigator.vibrate?.(40);
    setTyping(false);
    setProblem(undefined);
    setDraft(EMPTY_DRAFT);
    setAgain(false);
    setOpen(scanned);
    setKnown(findKnown(scanned));
  }
  function close(): void {
    if (open) acceptor.note(open);
    setOpen(undefined);
    setKnown(undefined);
  }

  // Nothing may open by itself over what somebody types or looks at, nor when they are about to leave.
  const isReading =
    open === undefined && !isTyping && !isBusy && photosOf === undefined && photo === undefined;
  const codes = useCodes(video, {
    what,
    reader,
    stream: camera.stream,
    isReading,
    onCodes: (codesNow) => {
      const scanned = acceptor.read(codesNow, performance.now(), what, grader);
      if (scanned) show(scanned);
    },
  });

  const read = useEffectEvent((file: File) => readPhoto(file, { reader, what, grader }));
  const take = useEffectEvent((scanned: Scanned | string) => {
    setPhoto(undefined);
    if (typeof scanned === 'string') setProblem(scanned);
    else show(scanned);
  });
  useEffect(() => {
    if (photo === undefined) return;
    let isOver = false;
    run(async () => {
      const scanned = await read(photo);
      if (!isOver) take(scanned);
    });
    return () => {
      isOver = true;
    };
  }, [photo]);

  const amounts = amountsOf(draft, hasCost);
  const isWhole = open !== undefined && (open.what === 'box' || open.grader !== undefined);
  const isOwned = known !== undefined && !isAgain;
  const canSave = isWhole && !isOwned && amounts !== undefined;

  /** Keeps it on the phone. Nothing here waits for the network. */
  async function save(): Promise<AddEntry | undefined> {
    if (!canSave || isBusy) return undefined;
    if (amounts.priceCents === 0 && !(await isFree())) return undefined;
    setBusy(true);
    setProblem(undefined);
    const items = newItems(open, draft, box, { ...amounts, ships: payments && ships });
    const entries: AddEntry[] = [];
    try {
      for (const item of items) entries.push(await keepItem({ sellerId, ...item }));
      close();
    } catch {
      // Of ten boxes some can be kept already. The next tap adds only the others.
      setDraft({ ...draft, count: draft.count - entries.length });
      setProblem('This phone could not keep it. It may be full. Write it down, or try again.');
    }
    setAdded([...added, ...entries]);
    setBusy(false);
    return entries.length === items.length ? entries[0] : undefined;
  }
  async function saveWithPhotos(): Promise<void> {
    const entry = await save();
    if (entry === undefined) return;
    const { slab } = entry.body;
    setPhotosOf({
      item: { addId: entry.id },
      sellerId,
      title: entry.title,
      kind: what,
      ...(slab && { slab: { grader: slab.grader, certNumber: slab.certNumber ?? null } }),
    });
  }
  async function finish(): Promise<void> {
    setPhoto(undefined);
    const [only] = added;
    if (what === 'box' || only === undefined) replace('/inventory');
    else if (added.length > 1) replace('/inventory?show=unnamed');
    else {
      setBusy(true);
      const entry = await whenDone(only.id, isOffline ? 0 : 3_000);
      if (!isHere.current) return;
      replace(`/inventory/${(entry.kind === 'add' && entry.itemId) || entry.id}`);
    }
  }

  return (
    <Frame
      title={TITLES[what]}
      back="/sell"
      isFlow
      icons={added.length > 0 && <span className="muted">{added.length} added</span>}
      bar={
        open === undefined ? (
          <>
            {added.length > 0 && (
              <Button kind="main" isBusy={isBusy} onTap={finish}>
                Done
              </Button>
            )}
            <Button
              kind="second"
              onTap={() => {
                setPhoto(undefined);
                setTyping(true);
              }}
            >
              Type the number
            </Button>
          </>
        ) : (
          !isOwned && (
            <>
              <Button kind="main" isBusy={isBusy} isDisabled={!canSave} onTap={save}>
                Next
              </Button>
              <Button kind="second" icon="camera" isDisabled={!canSave} onTap={saveWithPhotos}>
                Photos
              </Button>
            </>
          )
        )
      }
    >
      <div className={`scan-page${open ? ' is-open' : ''}`}>
        {(open === undefined || open !== passedOn) && (
          <Viewfinder camera={camera} video={video}>
            <div className="target code" />
          </Viewfinder>
        )}
        <div className="scan-below stack tight">
          {problem !== undefined && <Note kind="bad" text={problem} />}
          {open === undefined ? (
            <Looking
              what={what}
              codes={codes}
              camera={camera}
              hasPhoto={photo !== undefined}
              onPhoto={(file) => {
                setProblem(undefined);
                setPhoto(file);
              }}
              added={added}
            >
              {role === 'owner' && (
                <Switch
                  label="Also ask what I paid"
                  hint="Only you see it"
                  isOn={asksCost}
                  onChange={setAsksCost}
                />
              )}
            </Looking>
          ) : (
            <>
              <div className="scan-name">
                <div role="status">
                  <h2>
                    {open.what === 'box'
                      ? `Box ${printedUpc(open.upc)}`
                      : [open.grader, open.certNumber].filter(Boolean).join(' ')}
                  </h2>
                </div>
                <IconButton icon="close" label="Do not add it" onTap={close} />
              </div>
              {known && isOwned ? (
                <HaveIt
                  line={known}
                  onSell={() => setSelling(known)}
                  onAnyway={() => setAgain(true)}
                />
              ) : (
                <>
                  {elsewhere && (
                    <p>
                      Your shop had this number before.{' '}
                      <Link href={`/inventory/${elsewhere}`}>Open it</Link>
                    </p>
                  )}
                  {open.what === 'box' ? (
                    <BoxPart
                      box={box}
                      upc={open.upc}
                      count={draft.count}
                      onCount={(count) => setDraft({ ...draft, count })}
                      onWritten={(product) => setDraft({ ...draft, box: product })}
                    />
                  ) : open.grader === undefined ? (
                    <div className="stack tight">
                      <p>Who graded it?</p>
                      <Graders
                        all={gradersOf(open.certNumber, GRADERS)}
                        onChoose={(by) => {
                          setGrader(by);
                          show({ ...open, grader: by });
                        }}
                      />
                    </div>
                  ) : (
                    <Grade
                      grader={open.grader}
                      grade={draft.grade}
                      onGrade={(grade) => setDraft({ ...draft, grade })}
                    />
                  )}
                  {isWhole && (
                    <Amounts
                      draft={draft}
                      onDraft={setDraft}
                      hasCost={hasCost}
                      onEnter={() => {
                        // The key that was for "Add to my shop" can arrive here too, and nobody has said anything yet.
                        if (open !== passedOn || draft !== EMPTY_DRAFT) run(save);
                      }}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      <Sheet title="Type the number" isOpen={isTyping} onClose={() => setTyping(false)}>
        <TypeNumber what={what} grader={grader} onGrader={setGrader} onDone={show} />
      </Sheet>
      {photosOf && photoParts && (
        <photoParts.PhotoSheet
          of={photosOf}
          sides={['front', 'back']}
          camera={camera}
          reader={reader}
          onClose={() => setPhotosOf(undefined)}
        />
      )}
      {selling && stockParts && (
        <stockParts.SoldSheet
          sold={{ ...selling, item: selling.ref }}
          isOpen
          onClose={() => {
            setSelling(undefined);
            close();
          }}
        />
      )}
    </Frame>
  );
}
