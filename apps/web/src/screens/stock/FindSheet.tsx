'use client';
import type { Grader } from '@app/domain';
import { useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import { createAcceptor, type Scanned } from '../../capture/accept.ts';
import { type CameraTrouble, useCamera } from '../../capture/camera.ts';
import { passOn, take as takePassedOn } from '../../capture/passed-on.ts';
import { useReader } from '../../capture/reader.ts';
import type { Hold } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { useCodes } from '../capture/use-codes.ts';
import { TROUBLES, Viewfinder } from '../capture/Viewfinder.tsx';
import type { Sellable } from './SoldForm.tsx';
import { type Line, search } from './stock.ts';
import './find.css';

/** So many at once. Whoever does not see theirs types a word. */
const SHOWN = 20;

interface FindSheetProps {
  /** The own cards that are not sold, as the inventory has them. */
  lines: readonly Line[];
  holds: readonly Hold[];
  isWhole: boolean;
  /** The phone has said which cards there are. */
  isKnown: boolean;
  isOpen: boolean;
  onFound: (sold: Sellable) => void;
  onClose: () => void;
}

/** Which card was sold: the slab in front of the camera, or a word of its name. All of it works without a connection. */
export function FindSheet({ isOpen, onClose, ...form }: FindSheetProps) {
  return (
    <Sheet title="Which card did you sell?" isOpen={isOpen} onClose={onClose}>
      <FindForm {...form} />
    </Sheet>
  );
}

const sellable = ({ ref, sellerId, name, photo, cut, priceCents }: Line): Sellable => ({
  item: ref,
  sellerId,
  name,
  photo,
  cut,
  priceCents,
});

/** Here a search is the other way, and no photo. */
const WHY = {
  ...TROUBLES,
  blocked: 'The camera is blocked. Allow it in the settings of your phone.',
};

type Slab = Extract<Scanned, { what: 'slab' }>;
/** The own card with this number. A bare number does not say who has graded it. */
const lineOf = (lines: readonly Line[], { grader, certNumber }: Slab): Line | undefined =>
  lines.find(
    ({ name }) =>
      typeof name !== 'string' &&
      name.slab?.certNumber === certNumber &&
      (grader === undefined || name.slab.grader === grader),
  );

function FindForm({
  lines,
  holds,
  isWhole,
  isKnown,
  onFound,
}: Omit<FindSheetProps, 'isOpen' | 'onClose'>) {
  const [isScanning, setScanning] = useState(false);
  /** One that this shop does not have. */
  const [unknown, setUnknown] = useState<Slab>();
  /** Why there is no picture. Then the search is back by itself. */
  const [trouble, setTrouble] = useState<CameraTrouble>();
  const [words, setWords] = useState('');
  const wanted = useDeferredValue(words);
  const free = useMemo(() => lines.filter(({ sale }) => sale === undefined), [lines]);
  // Whoever has a card on hold comes to the booth and pays, so those are the first.
  const found = useMemo(
    () => search(free, wanted).toSorted((a, b) => Number(b.isHeld) - Number(a.isHeld)),
    [free, wanted],
  );
  const holderOf = ({ id }: Line) => holds.find(({ itemId }) => itemId === id);

  function show(slab: Slab): void {
    const line = lineOf(lines, slab);
    if (line) onFound(sellable(line));
    else {
      setUnknown(slab);
      setScanning(false);
    }
  }
  const { grader } = unknown ?? {};
  return (
    <>
      {isScanning ? (
        <>
          <Scanner
            onFound={show}
            onTrouble={(why) => {
              setTrouble(why);
              setScanning(false);
            }}
          />
          <Button onTap={() => setScanning(false)}>Search instead</Button>
        </>
      ) : (
        <Button
          kind="second"
          icon="scan"
          onTap={() => {
            setUnknown(undefined);
            setTrouble(undefined);
            setScanning(true);
          }}
        >
          Scan the slab
        </Button>
      )}
      {trouble && <p role="status">{WHY[trouble]}</p>}
      {unknown && (
        <Note
          kind="info"
          text={`${[grader, unknown.certNumber].filter(Boolean).join(' ')} is not in your inventory${isWhole ? '' : ' on this phone'}.`}
          {...(grader && {
            action: { label: 'Add it to my shop', onTap: () => addFirst(grader, unknown) },
          })}
        />
      )}
      {!isScanning && (
        <>
          <SearchField
            label="Search your cards"
            placeholder="Search your cards"
            value=""
            onSearch={setWords}
            onText={setWords}
          />
          {!isKnown && <Loading />}
          {isKnown && found.length === 0 && (
            <p role="status">
              {free.length === 0
                ? 'You have no cards to sell right now.'
                : 'No card fits. Try fewer words.'}
            </p>
          )}
          {found.length > 0 && (
            <ul className="rows find-list">
              {found.slice(0, SHOWN).map((line) => {
                const hold = line.isHeld ? holderOf(line) : undefined;
                return (
                  <CardRow
                    key={line.id}
                    item={line.name}
                    photo={line.photo}
                    cut={line.cut}
                    hasBadges
                    onTap={() => onFound(sellable(line))}
                  >
                    {hold ? (
                      <span className="find-held">
                        On hold for {hold.other.displayName}, {money(hold.amountCents)}
                      </span>
                    ) : (
                      <Price price={askingPrice(line.priceCents)} />
                    )}
                  </CardRow>
                );
              })}
            </ul>
          )}
          {found.length > SHOWN && (
            <p className="muted">
              {(found.length - SHOWN).toLocaleString('en-US')} more. Type a name or a number.
            </p>
          )}
        </>
      )}
    </>
  );
}

/** The scanner opens with this slab, and from there it can be sold as well. */
function addFirst(grader: Grader, { certNumber }: Slab): void {
  takePassedOn();
  passOn({ grader, certNumber });
  go('/sell/scan');
}

/** Only here while somebody scans, so the camera is given back with it. */
function Scanner({
  onFound,
  onTrouble,
}: {
  onFound: (slab: Slab) => void;
  onTrouble: (why: CameraTrouble) => void;
}) {
  const camera = useCamera();
  const { state, stream } = camera;
  const tell = useEffectEvent(onTrouble);
  useEffect(() => {
    if (state !== 'off' && state !== 'opening' && state !== 'on') tell(state);
  }, [state]);
  const reader = useReader();
  const [acceptor] = useState(createAcceptor);
  const video = useRef<HTMLVideoElement>(null);
  const open = useEffectEvent(camera.open);
  useEffect(() => open(), []); // the tap on "Scan the slab" was for the camera
  const codes = useCodes(video, {
    what: 'slab',
    reader,
    stream,
    isReading: true,
    onCodes: (now) => {
      const scanned = acceptor.read(now, performance.now(), 'slab');
      if (scanned?.what !== 'slab') return;
      acceptor.note(scanned);
      navigator.vibrate?.(40);
      onFound(scanned);
    },
  });
  return (
    <>
      <div className="find-camera">
        <Viewfinder camera={camera} video={video}>
          <div className="target code" />
        </Viewfinder>
      </div>
      {/* Without a picture there is no frame to hold it in. */}
      <p role="status">
        {codes.state === 'broken'
          ? 'The scanner did not load. Search your cards instead.'
          : codes.state === 'no luck'
            ? 'No luck? Search for the number that you see.'
            : stream && 'Hold the code of the slab in the frame. On most slabs it is on the back.'}
      </p>
    </>
  );
}
