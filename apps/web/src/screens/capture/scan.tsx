'use client';
import { type Grader, GRADERS, printedUpc } from '@app/domain';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { now } from '../../api/clock.ts';
import { otherText } from '../../api/refusals.ts';
import { createAcceptor, gradersOf, type Scanned } from '../../capture/accept.ts';
import { useCamera } from '../../capture/camera.ts';
import { keepItem } from '../../capture/keep.ts';
import { createReader } from '../../capture/reader.ts';
import { LONG_SIDE } from '../../capture/settings.ts';
import { NoPhoto, shrink } from '../../capture/shrink.ts';
import { useOwn } from '../../kept.ts';
import { useCopy } from '../../offline/copy.ts';
import type { AddBody, AddEntry } from '../../offline/entries.ts';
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
import { type Line, linesOf } from '../stock/stock.ts';
import { Amounts } from './Amounts.tsx';
import { BoxPart } from './BoxPart.tsx';
import './capture.css';
import { isFree } from './free.ts';
import { Looking } from './Looking.tsx';
import { amountsOf, type Draft, EMPTY_DRAFT, lineOfSlab } from './new-item.ts';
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
  const [reader] = useState(createReader);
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
  const [open, setOpen] = useState<Scanned>();
  /** It is in the inventory already. */
  const [known, setKnown] = useState<Line>();
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [added, setAdded] = useState<readonly AddEntry[]>([]);
  const [isTyping, setTyping] = useState(false);
  const [selling, setSelling] = useState<Line>();
  const [photosOf, setPhotosOf] = useState<Photographed>();
  const [problem, setProblem] = useState<string>();
  const [isBusy, setBusy] = useState(false);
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

  const start = useEffectEvent(() => {
    // Whoever has tapped on "Scan a slab" wants the camera. Whoever has loaded this page again is asked first.
    if (navigator.userActivation?.isActive) camera.open();
  });
  useEffect(() => {
    start();
    return () => reader.end();
  }, [reader]);

  function show(scanned: Scanned): void {
    navigator.vibrate?.(40);
    setTyping(false);
    setProblem(undefined);
    setDraft(EMPTY_DRAFT);
    setOpen(scanned);
    setKnown(
      scanned.what === 'slab' && scanned.grader
        ? lineOfSlab(linesOf(copy, waiting, sellerId, now()), scanned.grader, scanned.certNumber)
        : undefined,
    );
  }
  function close(): void {
    if (open) acceptor.note(open, performance.now());
    setOpen(undefined);
    setKnown(undefined);
  }

  const isReading = open === undefined && !isTyping && photosOf === undefined;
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

  /** The camera of the phone has taken a photo of the code. */
  async function readPhoto(file: File): Promise<void> {
    setProblem(undefined);
    try {
      const { file: photo, width } = await shrink(file, LONG_SIDE);
      const once = createAcceptor();
      // Three sizes, because a bare number has to be read three times.
      for (const [turn, share] of [1, 0.8, 0.6].entries()) {
        const picture = await createImageBitmap(photo);
        const size = Math.round(width * share);
        const seen = await reader.ask('read', { picture, what, width: size });
        const scanned = once.read(seen, turn, what, grader);
        if (scanned) {
          show(scanned);
          return;
        }
      }
      setProblem('We cannot read a code in this photo. Type the number instead.');
    } catch (error) {
      const isPhoto = !(error instanceof NoPhoto);
      setProblem(
        isPhoto
          ? 'The scanner did not load. Type the number, or try again with a connection.'
          : otherText('photo', error.problem),
      );
    }
  }

  const amounts = amountsOf(draft, hasCost);
  const isWhole = open !== undefined && (open.what === 'box' || open.grader !== undefined);
  const canSave = isWhole && known === undefined && amounts !== undefined;

  /** Keeps it on the phone. Nothing here waits for the network. */
  async function save(): Promise<AddEntry | undefined> {
    if (!canSave || isBusy) return undefined;
    if (amounts.priceCents === 0 && !(await isFree())) return undefined;
    setBusy(true);
    setProblem(undefined);
    const rest = { ...amounts, ships: payments && ships };
    try {
      const entries = await keepAll(open, rest);
      setAdded([...added, ...entries]);
      close();
      return entries[0];
    } catch {
      setProblem('This phone could not keep it. It may be full. Write it down, or try again.');
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  async function keepAll(scanned: Scanned, rest: AddBody): Promise<AddEntry[]> {
    if (scanned.what === 'slab') {
      const { grader: by, certNumber } = scanned;
      if (by === undefined) return []; // canSave says so
      const slab = { grader: by, certNumber, ...(draft.grade !== '' && { grade: draft.grade }) };
      const body = { ...rest, slab };
      return [await keepItem({ sellerId, title: `${by} ${certNumber}`, body })];
    }
    const { upc } = scanned;
    const { body, name = `Box ${printedUpc(upc)}` } = box;
    // Nobody could say yet which box it is.
    const what = body === undefined ? { body: rest, upc } : { body: { ...rest, ...body } };
    const entries: AddEntry[] = [];
    for (let count = 0; count < draft.count; count += 1) {
      entries.push(await keepItem({ sellerId, title: name, ...what }));
    }
    return entries;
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
    const [only] = added;
    if (what === 'box' || only === undefined) replace('/inventory');
    else if (added.length > 1) replace('/inventory?show=unnamed');
    else {
      setBusy(true);
      const entry = await whenDone(only.id, isOffline ? 0 : 3_000);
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
            <Button kind="second" onTap={() => setTyping(true)}>
              Type the number
            </Button>
          </>
        ) : (
          known === undefined && (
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
        <Viewfinder camera={camera} video={video}>
          <div className="target code" />
        </Viewfinder>
        <div className="scan-below stack tight">
          {problem !== undefined && <Note kind="bad" text={problem} />}
          {open === undefined ? (
            <Looking what={what} codes={codes} camera={camera} onPhoto={readPhoto} added={added}>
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
              {known ? (
                <HaveIt
                  line={known}
                  onSell={() => setSelling(known)}
                  onAnyway={() => setKnown(undefined)}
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
                      onEnter={() => run(save)}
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
