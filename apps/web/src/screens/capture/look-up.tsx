'use client';
import {
  cleanCertNumber,
  type Grader,
  GRADERS,
  GRADES,
  SOLD_SITES,
  typedCompsWords,
} from '@app/domain';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { createAcceptor, gradersOf, type Scanned } from '../../capture/accept.ts';
import { useCamera } from '../../capture/camera.ts';
import { passOn, take as takePassedOn } from '../../capture/passed-on.ts';
import { readPhoto } from '../../capture/read-photo.ts';
import { type Reader, useReader } from '../../capture/reader.ts';
import { keepReader } from '../../offline/start.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { CardSearch } from '../../parts/CardSearch.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { GraderLink } from '../../parts/GraderLink.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { run } from '../../run.ts';
import { useUnsavedChoice } from '../../unsaved.ts';
import { inRoom } from '../../world.ts';
import { SeeMarket } from '../browse/SeeMarket.tsx';
import { InSoldPrices, SoldLinks } from '../browse/SoldPrices.tsx';
import './capture.css';
import { Looking } from './Looking.tsx';
import { Graders, TypeNumber } from './TypeNumber.tsx';
import { useCodes } from './use-codes.ts';
import { Viewfinder } from './Viewfinder.tsx';

const TITLE = 'Look up a slab';

type Slab = Extract<Scanned, { what: 'slab' }>;

/**
 * The last slab, in this tab only: an iPhone can throw the app out of its memory while somebody reads the page of the
 * grader. Anything may stand there, so it counts only when it is the number of a slab.
 */
const last = () => inRoom('look-up');
function readLast(): Slab | undefined {
  const [name, text = ''] = (sessionStorage.getItem(last()) ?? '').split(' ');
  const grader = GRADERS.find((one) => one === name);
  const certNumber = grader && cleanCertNumber(grader, text);
  return grader && certNumber ? { what: 'slab', grader, certNumber } : undefined;
}
function keepLast(text: string): void {
  try {
    sessionStorage.setItem(last(), text);
  } catch {
    // The phone is full. The result is still on the page.
  }
}

/**
 * The number of any slab, and the way to its grader. The phone knows all that is needed: nothing is saved and nobody is
 * asked, so it also works without an account and without a connection.
 */
export default function LookUp() {
  const reader = useReader();
  const [acceptor] = useState(createAcceptor);
  const [found, setFound] = useState(readLast);
  // Whoever has opened this page once can use its camera in a hall without Wi-Fi, also without a shop.
  useEffect(() => keepReader(), []);
  // The result is for the way to the grader and back. Whoever has gone on in the app comes back for another slab.
  useEffect(
    () => () => {
      if (location.pathname !== '/look-up') sessionStorage.removeItem(last());
    },
    [],
  );

  function show(scanned: Scanned): void {
    if (scanned.what !== 'slab') return;
    takePassedOn(); // whoever has another slab in the hand must not find the one before in the scanner
    const { grader, certNumber } = scanned;
    if (grader) keepLast(`${grader} ${certNumber}`);
    setFound(scanned);
  }
  function lookAgain(slab: Slab): void {
    acceptor.note(slab); // it can still lie in front of the camera
    sessionStorage.removeItem(last());
    setFound(undefined);
  }
  if (found) return <Found slab={found} onSlab={show} onAnother={() => lookAgain(found)} />;
  return <Finder reader={reader} acceptor={acceptor} onFound={show} />;
}

interface FinderProps {
  reader: Reader;
  acceptor: ReturnType<typeof createAcceptor>;
  onFound: (scanned: Scanned) => void;
}

/** Looks for the next slab. The camera is only on while this is on the page. */
function Finder({ reader, acceptor, onFound }: FinderProps) {
  const camera = useCamera();
  const video = useRef<HTMLVideoElement>(null);
  const [grader, setGrader] = useState<Grader>();
  const [isTyping, setTyping] = useState(false);
  /** The camera of the phone has taken it, and its code is not read yet. Whoever types the number drops it. */
  const [photo, setPhoto] = useState<File>();
  const [problem, setProblem] = useState<string>();
  useUnsavedChoice(photo !== undefined);

  const start = useEffectEvent(() => {
    // Whoever has tapped on "Look up a slab" wants the camera. Whoever has loaded this page again is asked first.
    if (navigator.userActivation?.isActive) camera.open();
  });
  useEffect(() => start(), []);

  const codes = useCodes(video, {
    what: 'slab',
    reader,
    stream: camera.stream,
    isReading: !isTyping && photo === undefined,
    onCodes: (codesNow) => {
      const scanned = acceptor.read(codesNow, performance.now(), 'slab');
      if (scanned === undefined) return;
      navigator.vibrate?.(40);
      onFound(scanned);
    },
  });

  const take = useEffectEvent((scanned: Scanned | string) => {
    setPhoto(undefined);
    if (typeof scanned === 'string') setProblem(scanned);
    else onFound(scanned);
  });
  useEffect(() => {
    if (photo === undefined) return;
    let isOver = false;
    run(async () => {
      const scanned = await readPhoto(photo, { reader, what: 'slab', grader: undefined });
      if (!isOver) take(scanned);
    });
    return () => {
      isOver = true;
    };
  }, [photo, reader]);

  return (
    <Frame
      title={TITLE}
      back="/cards"
      hasSearch={false}
      bar={
        <Button
          kind="second"
          onTap={() => {
            setPhoto(undefined);
            setTyping(true);
          }}
        >
          Type the number
        </Button>
      }
    >
      <div className="scan-page">
        <Viewfinder camera={camera} video={video}>
          <div className="target code" />
        </Viewfinder>
        <div className="scan-below stack tight">
          {problem !== undefined && <Note kind="bad" text={problem} />}
          <Looking
            what="slab"
            codes={codes}
            camera={camera}
            hasPhoto={photo !== undefined}
            onPhoto={(file) => {
              setProblem(undefined);
              setPhoto(file);
            }}
            added={[]}
          >
            <p className="muted">Nothing is saved.</p>
          </Looking>
        </div>
      </div>
      <Sheet title="Type the number" isOpen={isTyping} onClose={() => setTyping(false)}>
        <TypeNumber what="slab" grader={grader} onGrader={setGrader} onDone={onFound} />
      </Sheet>
    </Frame>
  );
}

interface FoundProps {
  slab: Slab;
  /** The same one, with its grader. */
  onSlab: (slab: Slab) => void;
  onAnother: () => void;
}

function Found({ slab, onSlab, onAnother }: FoundProps) {
  const { grader, certNumber } = slab;
  useUnsavedChoice(grader === undefined);
  return (
    <Frame
      title={TITLE}
      back="/cards"
      bar={
        <Button kind={grader ? 'main' : 'second'} onTap={onAnother}>
          Look up another
        </Button>
      }
    >
      <div className="scan-page">
        <section className="panel stack tight">
          <div className="scan-name" role="status">
            <h2>{[grader, certNumber].filter(Boolean).join(' ')}</h2>
          </div>
          {grader ? (
            <>
              <GraderLink grader={grader} certNumber={certNumber} />
              <p className="hint">
                A number that fits is no proof: fakes copy real numbers. Compare the slab in your
                hand.
              </p>
              <Button
                kind="second"
                icon="plus"
                onTap={() => {
                  passOn({ grader, certNumber });
                  go('/sell/scan'); // where a visitor signs in first, and comes back
                }}
              >
                Add to my shop
              </Button>
            </>
          ) : (
            <>
              <p>Who graded it?</p>
              <Graders
                all={gradersOf(certNumber, GRADERS)}
                onChoose={(by) =>
                  // The barcode of an older label has zeros in front that the grader does not know.
                  onSlab({
                    ...slab,
                    grader: by,
                    certNumber: cleanCertNumber(by, certNumber) ?? certNumber,
                  })
                }
              />
            </>
          )}
        </section>
        {grader && <WhatItSoldFor grader={grader} />}
      </div>
    </Frame>
  );
}

/**
 * The code of a slab has only a number, so the person says which card it is. Most slabs of others are not in our list,
 * because that has only what sellers have shown. What is typed then stays on this page, and we do not hear of it.
 */
function WhatItSoldFor({ grader }: { grader: Grader }) {
  const [card, setCard] = useState<Answer<'GET /v1/cards'>['cards'][number]>();
  const [isMissing, setMissing] = useState(false);
  const [typed, setTyped] = useState('');
  const [grade, setGrade] = useState('');
  useUnsavedChoice(card !== undefined);
  const words = grade === '' ? '' : typedCompsWords(typed, { grader, grade });
  return (
    <section className="panel stack" aria-label="What it sold for">
      <h2>What it sold for</h2>
      {card === undefined && !isMissing ? (
        <>
          <p>Which card is it?</p>
          <CardSearch onPick={setCard} onMissing={() => setMissing(true)} />
        </>
      ) : (
        <>
          {card ? (
            <ul>
              <CardRow item={{ card }} />
            </ul>
          ) : (
            <Field
              label="Player, year, set and number"
              maxLength={200}
              value={typed}
              onValue={setTyped}
            />
          )}
          <Select
            label="Grade"
            empty="Choose the grade"
            value={grade}
            onValue={setGrade}
            options={GRADES[grader].map((one) => ({ value: one, label: one }))}
          />
          {card && grade !== '' && (
            <InSoldPrices cardId={card.id} copy={{ grader, grade }} isOpen />
          )}
          {card && (
            <SeeMarket
              item={{ card, sealedProduct: null, slab: { grader, grade: grade || null } }}
            />
          )}
          {!card && words !== '' && (
            <SoldLinks
              words={words}
              sites={SOLD_SITES.map(({ name, linkFor }) => ({ site: name, ...linkFor(words) }))}
            />
          )}
          {card ? (
            <Button onTap={() => setCard(undefined)}>It is another one</Button>
          ) : (
            <Button onTap={() => setMissing(false)}>Search the list</Button>
          )}
        </>
      )}
    </section>
  );
}
