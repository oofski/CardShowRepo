'use client';
import type { Corners, Grader } from '@app/domain';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { otherText } from '../../api/refusals.ts';
import { type Code, understand } from '../../capture/accept.ts';
import type { Camera } from '../../capture/camera.ts';
import { startCorners } from '../../capture/corners.ts';
import { type Hint, hintFor } from '../../capture/hints.ts';
import { keepPhoto, type PhotoOf } from '../../capture/keep.ts';
import type { Reader } from '../../capture/reader.ts';
import { HINT_EVERY_MS, LONG_SIDE } from '../../capture/settings.ts';
import {
  type Area,
  NoPhoto,
  shrink,
  type Shrunk,
  toJpeg,
  turnPhoto,
} from '../../capture/shrink.ts';
import { areaOf } from '../../capture/view.ts';
import type { PhotoEntry } from '../../offline/entries.ts';
import { changeEntry } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { run } from '../../run.ts';
import './capture.css';
import { CornerEditor } from './CornerEditor.tsx';
import { WARNINGS } from './photo-text.ts';
import { PickPhoto } from './PickPhoto.tsx';
import { Viewfinder } from './Viewfinder.tsx';
import { useIsHere } from '../deals/here.ts';

type Side = PhotoEntry['side'];

/** What is photographed. */
export interface Photographed extends PhotoOf {
  kind: 'slab' | 'card' | 'box';
  slab?: { grader: Grader; certNumber: string | null };
}

interface PhotoSheetProps {
  of: Photographed;
  /** One after the other. */
  sides: readonly Side[];
  camera: Camera;
  reader: Reader;
  onClose: () => void;
}

const SIDES: Record<Side, string> = { front: 'Front', back: 'Back', other: 'Photo' };

/** Takes the photos of one card and keeps them on the phone. The camera belongs to the page that opens it. */
export function PhotoSheet({ of, sides, camera, reader, onClose }: PhotoSheetProps) {
  const [step, setStep] = useState(0);
  /** The front that was just taken, for somebody who is not happy with it. */
  const [before, setBefore] = useState<string>();
  const side = sides[step] ?? 'other';
  function goOn(entryId: string): void {
    if (step + 1 === sides.length) onClose();
    setBefore(entryId);
    setStep(step + 1);
  }
  return (
    <Sheet title={`${SIDES[side]} of ${of.title}`} isOpen onClose={onClose}>
      <OneSide
        key={step}
        of={of}
        side={side}
        camera={camera}
        reader={reader}
        onDone={goOn}
        {...(step > 0 && {
          onAgain: async () => {
            if (before !== undefined) await changeEntry(before, 'delete');
            setStep(step - 1);
          },
        })}
        onLeaveOut={onClose}
      />
    </Sheet>
  );
}

/** A photo that a person has to look at. */
interface Taken {
  photo: Shrunk;
  /** Its address, which only this page has. */
  url: string;
  corners: Corners | undefined;
  /** Why it would be better to take it again. */
  doubts: string[];
  /** It shows the number of another slab. */
  isOther: boolean;
}

interface OneSideProps extends Pick<PhotoSheetProps, 'of' | 'camera' | 'reader'> {
  side: Side;
  onDone: (entryId: string) => void;
  /** Takes the side before once more. */
  onAgain?: () => Promise<void>;
  onLeaveOut: () => void;
}

function OneSide({ of, side, camera, reader, onDone, onAgain, onLeaveOut }: OneSideProps) {
  const hasCorners = of.kind === 'slab' && side !== 'other';
  const [taken, setTaken] = useState<Taken>();
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const isHere = useIsHere();
  const urls = useRef<string[]>([]);
  useEffect(() => {
    const made = urls.current;
    return () => {
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, []);
  function present(photo: Shrunk, about: Omit<Taken, 'photo' | 'url'>): void {
    const url = URL.createObjectURL(photo.file);
    urls.current.push(url);
    setTaken({ ...about, photo, url });
  }

  async function save(photo: Shrunk, corners?: Corners): Promise<void> {
    setBusy(true);
    try {
      onDone(await keepPhoto(of, side, photo.file, corners));
    } catch {
      setBusy(false);
      setProblem('This phone could not keep the photo. It may be full.');
    }
  }
  async function look(make: () => Promise<Shrunk>): Promise<void> {
    if (isBusy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const photo = await make();
      if (!hasCorners) {
        present(photo, { corners: undefined, doubts: [], isOther: false });
        return;
      }
      const picture = await createImageBitmap(photo.file);
      // Without the reader a person looks at every photo.
      const checked = await reader.ask('check', { picture }).catch(() => undefined);
      if (!isHere.current) return;
      const other = otherSlab(checked?.codes ?? [], of.slab);
      const doubts = [
        ...(other === undefined ? [] : [other]),
        ...(checked?.warnings ?? []).map((warning) => WARNINGS[warning]),
      ];
      if (checked?.isSure && doubts.length === 0) await save(photo);
      else {
        const corners = startCorners(checked?.corners, photo);
        present(photo, { corners, doubts, isOther: other !== undefined });
      }
    } catch (error) {
      if (!(error instanceof NoPhoto)) throw error;
      setProblem(otherText('photo', error.problem));
    } finally {
      setBusy(false);
    }
  }
  async function turnIt(before: Taken): Promise<void> {
    setBusy(true); // or somebody could send it as it was
    try {
      present(await turnPhoto(before.photo), before);
    } finally {
      setBusy(false);
    }
  }
  const takeAgain = () => {
    setTaken(undefined);
    setProblem(undefined);
  };

  return (
    <>
      {problem !== undefined && <Note kind="bad" text={problem} />}
      {taken === undefined ? (
        <Shot
          of={of}
          camera={camera}
          reader={reader}
          hasHints={hasCorners && !isBusy}
          isBusy={isBusy}
          onTake={(make) => run(() => look(make))}
        />
      ) : (
        <Look
          taken={taken}
          isBusy={isBusy}
          onTurn={() => turnIt(taken)}
          onSave={async (corners) => {
            if (!taken.isOther || (await isMeant(taken.doubts[0]))) {
              await save(taken.photo, corners);
            } else takeAgain();
          }}
          onAgain={takeAgain}
        />
      )}
      {taken === undefined && onAgain && (
        <div className="two">
          <Button onTap={onAgain}>Front again</Button>
          <Button onTap={onLeaveOut}>Leave it out</Button>
        </div>
      )}
    </>
  );
}

/** Nobody sells a card with the photo of another one by mistake. The server looks at the number again. */
const isMeant = (text: string | undefined): Promise<boolean> =>
  ask({
    title: 'Is this the right slab?',
    ...(text !== undefined && { text }),
    yes: 'Keep the photo',
    no: 'Take it again',
    careful: true,
  });

/** The photo shows the code of another slab. */
function otherSlab(codes: readonly Code[], slab: Photographed['slab']): string | undefined {
  if (!slab?.certNumber) return undefined;
  const { grader, certNumber } = slab;
  // Only a link says for certain whose number it is.
  const found = codes
    .filter(({ text }) => text.includes('/'))
    .map((code) => understand(code, 'slab'));
  const others = found.flatMap((one) => (one?.what === 'slab' && one.grader ? [one] : []));
  if (others.some((one) => one.certNumber === certNumber && one.grader === grader))
    return undefined;
  const [other] = others;
  return (
    other &&
    `This photo shows ${other.grader} ${other.certNumber}, and the card is ${grader} ${certNumber}.`
  );
}

/** The share of the width that goes along on each side of the frame. */
const RIM = 0.08;

/** What comes on the photo: the frame and a little around it, or all that the camera shows. */
function shownArea(video: HTMLVideoElement | null, frame: HTMLElement | null): Area | undefined {
  if (video === null || video.videoWidth === 0) return undefined;
  const view = { width: video.clientWidth, height: video.clientHeight };
  const rim = view.width * RIM;
  const part = frame && {
    x: frame.offsetLeft - rim,
    y: frame.offsetTop - rim,
    width: frame.offsetWidth + 2 * rim,
    height: frame.offsetHeight + 2 * rim,
  };
  return areaOf(view, { width: video.videoWidth, height: video.videoHeight }, part ?? undefined);
}

function Shot({
  of: { kind },
  camera,
  reader,
  hasHints,
  isBusy,
  onTake,
}: Pick<PhotoSheetProps, 'of' | 'camera' | 'reader'> & {
  hasHints: boolean;
  isBusy: boolean;
  onTake: (make: () => Promise<Shrunk>) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const areaNow = useCallback(() => shownArea(video.current, frame.current), []);
  const hint = useHint(video, areaNow, { camera, reader, isOn: hasHints });

  function shoot(): void {
    const [{ current }, area] = [video, areaNow()];
    if (current !== null && area !== undefined) onTake(() => toJpeg(current, area));
  }
  const fromFile = (file: File) => onTake(() => shrink(file, LONG_SIDE));
  return (
    <>
      <div className="finder-photo">
        <Viewfinder camera={camera} video={video}>
          {kind !== 'box' && (
            <div ref={frame} className={`target ${kind}${hint?.isGood ? ' fits' : ''}`} />
          )}
        </Viewfinder>
      </div>
      {camera.state === 'on' && (
        <>
          <p role="status" className="hint-line">
            {isBusy ? 'Looking at the photo.' : (hint?.text ?? FIRST[kind])}
          </p>
          <Button kind="main" icon="camera" isBusy={isBusy} onTap={shoot}>
            Take the photo
          </Button>
        </>
      )}
      <div className="two">
        <PickPhoto
          label="Phone’s camera"
          isCamera
          isDisabled={isBusy}
          onOpen={camera.pause}
          onCancel={camera.resume}
          onPick={(file) => {
            camera.resume();
            fromFile(file);
          }}
        />
        <PickPhoto label="Your photos" isDisabled={isBusy} onPick={fromFile} />
      </div>
    </>
  );
}
const FIRST = {
  slab: 'Lay the slab on a plain, dark sheet.',
  card: 'Fit the card into the frame.',
  box: 'Show all of the box.',
};

/** What to do for a better photo. It has to be true for two looks, or it would flicker. */
function useHint(
  video: RefObject<HTMLVideoElement | null>,
  areaNow: () => Area | undefined,
  { camera: { stream }, reader, isOn }: { camera: Camera; reader: Reader; isOn: boolean },
): Hint | undefined {
  const [hint, setHint] = useState<Hint>();
  useEffect(() => {
    if (stream === undefined || !isOn) return;
    let isOver = false;
    let last: string | undefined;
    const look = async () => {
      while (!isOver) {
        await new Promise((resolve) => setTimeout(resolve, HINT_EVERY_MS));
        const [{ current }, area] = [video, areaNow()];
        if (isOver || current === null || area === undefined) continue;
        const { x, y, width, height } = area;
        const picture = await createImageBitmap(current, x, y, width, height);
        const next = hintFor(await reader.ask('look', { picture }));
        if (!isOver && next.text === last) setHint(next);
        last = next.text;
      }
    };
    look().catch(() => {}); // the photo can be taken without them
    return () => {
      isOver = true;
    };
  }, [stream, isOn, video, areaNow, reader]);
  return hint;
}

/** A person decides about the photo. */
function Look({
  taken: { photo, url, corners, doubts },
  isBusy,
  onSave,
  onTurn,
  onAgain,
}: {
  taken: Taken;
  isBusy: boolean;
  onSave: (corners?: Corners) => unknown;
  onTurn: () => unknown;
  onAgain: () => void;
}) {
  const again = <Button onTap={onAgain}>Take it again</Button>;
  return (
    <>
      {doubts.map((text) => (
        <Note key={text} kind="warn" text={text} />
      ))}
      {corners ? (
        <CornerEditor photo={url} size={photo} first={corners} isBusy={isBusy} onFits={onSave}>
          {again}
        </CornerEditor>
      ) : (
        <>
          <img className="look" src={url} alt="What the camera took" />
          <Button icon="turn" onTap={onTurn}>
            Turn
          </Button>
          <div className="fit-bar">
            <Button kind="main" isBusy={isBusy} onTap={() => onSave()}>
              Use this photo
            </Button>
            {again}
          </div>
        </>
      )}
    </>
  );
}
