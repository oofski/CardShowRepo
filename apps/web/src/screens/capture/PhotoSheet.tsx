'use client';
import type { Corners, Grader } from '@app/domain';
import { useEffect, useRef, useState } from 'react';

import { otherText } from '../../api/refusals.ts';
import { otherSlab } from '../../capture/accept.ts';
import type { Camera } from '../../capture/camera.ts';
import { startCorners } from '../../capture/corners.ts';
import { keepPhoto, type PhotoOf } from '../../capture/keep.ts';
import type { Reader } from '../../capture/reader.ts';
import { ANSWER_MS } from '../../capture/settings.ts';
import { NoPhoto, type Shrunk, turnPhoto } from '../../capture/shrink.ts';
import type { PhotoEntry } from '../../offline/entries.ts';
import { changeEntry } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { report } from '../../report.ts';
import { run } from '../../run.ts';
import './capture.css';
import { CornerEditor } from './CornerEditor.tsx';
import { WARNINGS } from './photo-text.ts';
import { Shot } from './Shot.tsx';
import { useIsHere } from '../../here.ts';
import { within } from '../../within.ts';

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
  onKept?: () => void;
  onClose: () => void;
}

const SIDES: Record<Side, string> = { front: 'Front', back: 'Back', other: 'Photo' };

/** Takes the photos of one card and keeps them on the phone. The camera belongs to the page that opens it. */
export function PhotoSheet({ of, sides, camera, reader, onKept, onClose }: PhotoSheetProps) {
  const [step, setStep] = useState(0);
  /** The front that was just taken, for somebody who is not happy with it. */
  const [before, setBefore] = useState<string>();
  const side = sides[step] ?? 'other';
  function goOn(entryId: string): void {
    onKept?.();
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
      if (!isHere.current) return; // or the reader would start again for nobody
      if (!hasCorners) {
        present(photo, { corners: undefined, doubts: [], isOther: false });
        return;
      }
      const picture = await createImageBitmap(photo.file);
      // Without the reader a person looks at every photo.
      const answer = within(ANSWER_MS, reader.ask('check', { picture }));
      const checked = await answer.catch(() => undefined);
      if (!isHere.current) return;
      const { slab } = of;
      const other = slab && otherSlab(checked?.codes ?? [], slab);
      const doubts = (checked?.warnings ?? []).map((warning) => WARNINGS[warning]);
      if (other) {
        doubts.unshift(
          `This photo shows ${other}, and the card is ${slab.grader} ${slab.certNumber}.`,
        );
      }
      if (checked?.isSure && doubts.length === 0) await save(photo);
      else {
        const corners = startCorners(checked?.corners, photo);
        present(photo, { corners, doubts, isOther: other !== undefined });
      }
    } catch (error) {
      if (error instanceof NoPhoto) setProblem(otherText('photo', error.problem));
      else {
        report(error);
        setProblem('That did not work. Try it once more.');
      }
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
          kind={of.kind}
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
          <Button isDisabled={isBusy} onTap={onAgain}>
            Front again
          </Button>
          <Button isDisabled={isBusy} onTap={onLeaveOut}>
            Leave it out
          </Button>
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
