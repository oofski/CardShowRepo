'use client';
import type { Corners, Grader } from '@app/domain';
import type { LightCheck, Shape } from '@app/slab';
import { useEffect, useRef, useState } from 'react';

import { otherText } from '../../api/refusals.ts';
import { otherSlab } from '../../capture/accept.ts';
import type { Camera } from '../../capture/camera.ts';
import { startCorners, turn } from '../../capture/corners.ts';
import { keepPhoto, type PhotoOf } from '../../capture/keep.ts';
import { numberOf, type Reader } from '../../capture/reader.ts';
import { ANSWER_MS } from '../../capture/settings.ts';
import { NoPhoto, type Shrunk, turnPhoto } from '../../capture/shrink.ts';
import type { PhotoEntry } from '../../offline/entries.ts';
import { changeEntry } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { report } from '../../report.ts';
import { addStep } from '../../router.tsx';
import { run } from '../../run.ts';
import './capture.css';
import { CornerEditor } from './CornerEditor.tsx';
import { LIGHTENED, lightWarning, TILT_IT, WARNINGS, whereIsLight } from './photo-text.ts';
import { type News, SecondPhoto } from './SecondPhoto.tsx';
import { Shot } from './Shot.tsx';
import { type About, Studio } from './Studio.tsx';
import { useIsHere } from '../../here.ts';
import { LOOK_MS, within } from '../../within.ts';

type Side = PhotoEntry['side'];

/** What is photographed. */
export interface Photographed extends PhotoOf {
  kind: 'slab' | 'card' | 'box';
  slab?: { grader: Grader; certNumber: string | null };
}

export interface PhotoSheetProps {
  of: Photographed;
  /** One after the other. */
  sides: readonly Side[];
  camera: Camera;
  reader: Reader;
  /** Where a photo goes. Without it, into the queue of the phone, for a card that is there already. */
  keep?: (side: Side, photo: Shrunk, corners?: Corners) => Promise<string>;
  onKept?: () => void;
  onClose: () => void;
}

const SIDES: Record<Side, string> = { front: 'Front', back: 'Back', other: 'Photo' };

/** Takes the photos of one card and keeps them on the phone. The camera belongs to the page that opens it. */
export function PhotoSheet({
  of,
  sides,
  camera,
  reader,
  keep = (side, photo, corners) => keepPhoto(of, side, photo.file, corners),
  onKept,
  onClose,
}: PhotoSheetProps) {
  const [step, setStep] = useState(0);
  /** The front that was just taken, for somebody who is not happy with it. */
  const [before, setBefore] = useState<string>();
  const side = sides[step] ?? 'other';
  /** A second photo of the same side is taken. It is a step of its own: the X and the back button only undo that one. */
  const [isSecond, setSecond] = useState(false);
  const undo = useRef<() => void>(undefined);
  function openSecond(): void {
    setSecond(true);
    undo.current = addStep(() => setSecond(false));
  }
  function leaveSecond(): void {
    setSecond(false);
    undo.current?.();
  }
  function goOn(entryId: string): void {
    onKept?.();
    if (step + 1 === sides.length) onClose();
    setBefore(entryId);
    setStep(step + 1);
  }
  return (
    <Sheet
      title={
        isSecond
          ? `Second photo of the ${SIDES[side].toLowerCase()}`
          : `${SIDES[side]} of ${of.title}`
      }
      isOpen
      onClose={isSecond ? leaveSecond : onClose}
    >
      <OneSide
        key={step}
        of={of}
        side={side}
        camera={camera}
        reader={reader}
        keep={keep}
        isSecond={isSecond}
        onSecond={openSecond}
        onFirst={leaveSecond}
        onDone={goOn}
        {...(step > 0 && {
          onAgain: async () => {
            if (before !== undefined && before !== '') await changeEntry(before, 'delete');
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
  /** The phone has found it by itself, so the finished picture comes first and not the corners. */
  isSure: boolean;
  /** Why it would be better to take it again. */
  doubts: string[];
  /** Whether it is too dark, or has a shadow on it. Undefined when nothing could look at it. */
  light: LightCheck | undefined;
  /** It shows the number of another slab. */
  isOther: boolean;
}

interface OneSideProps extends Pick<PhotoSheetProps, 'of' | 'camera' | 'reader'> {
  side: Side;
  keep: NonNullable<PhotoSheetProps['keep']>;
  /** Whether a second photo of it is taken, and the ways there and back. */
  isSecond: boolean;
  onSecond: () => void;
  onFirst: () => void;
  onDone: (entryId: string) => void;
  /** Takes the side before once more. */
  onAgain?: () => Promise<void>;
  onLeaveOut: () => void;
}

function OneSide({
  of,
  side,
  camera,
  reader,
  keep,
  isSecond,
  onSecond,
  onFirst,
  onDone,
  onAgain,
  onLeaveOut,
}: OneSideProps) {
  const shape: Shape = of.kind === 'slab' ? 'slab' : 'card';
  const hasCorners = of.kind !== 'box' && side !== 'other';
  const [taken, setTaken] = useState<Taken>();
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [news, setNews] = useState<News>();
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
  async function lightOf(
    { file }: Shrunk,
    ms: number,
    corners?: Corners,
  ): Promise<LightCheck | undefined> {
    try {
      const picture = await createImageBitmap(file);
      const answer = reader.ask('light', { picture, photo: numberOf(file), corners, shape });
      return await within(ms, answer);
    } catch {
      return undefined;
    }
  }

  async function save(photo: Shrunk, corners?: Corners): Promise<void> {
    setBusy(true);
    try {
      onDone(await keep(side, photo, corners));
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
        // The photo is of use without the answer, so nobody waits long for it.
        const light = await lightOf(photo, LOOK_MS);
        if (!isHere.current) return;
        present(photo, { corners: undefined, isSure: false, doubts: [], light, isOther: false });
        return;
      }
      const picture = await createImageBitmap(photo.file);
      const input = { picture, photo: numberOf(photo.file), shape };
      // Without the reader a person looks at every photo.
      const answer = within(ANSWER_MS, reader.ask('check', input));
      const checked = await answer.catch(() => undefined);
      if (!isHere.current) return;
      const { slab } = of;
      const other = slab && otherSlab(checked?.codes ?? [], slab);
      const light = checked?.light;
      const doubts = (checked?.warnings ?? [])
        .filter((warning) => warning !== 'grainy' || !light?.isDark) // a dark photo is, and one reason is enough
        .map((warning) => WARNINGS[warning]);
      if (other) {
        doubts.unshift(
          `This photo shows ${other}, and the card is ${slab.grader} ${slab.certNumber}.`,
        );
      }
      // Somebody looks at each card without a case: its edge is harder to find, and it is their first look at it.
      const isSure =
        shape === 'card'
          ? checked?.corners !== undefined
          : checked?.isSure === true && doubts.length === 0;
      if (shape === 'slab' && isSure && isGood(light)) await save(photo);
      else {
        const corners = startCorners(checked?.corners, photo, shape);
        present(photo, { corners, isSure, doubts, light, isOther: other !== undefined });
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
    setNews(undefined);
  };
  async function keepIt({ photo, isOther, doubts }: Taken, corners?: Corners): Promise<void> {
    if (!isOther || (await isMeant(doubts[0]))) await save(photo, corners);
    else takeAgain();
  }
  /** Only now it is known what is the card and what is not. True when the finished picture comes next. */
  async function fit(before: Taken, corners: Corners): Promise<boolean> {
    setBusy(true);
    // When nothing could look at the photo before, nothing will now.
    const light = before.light && (await lightOf(before.photo, ANSWER_MS, corners));
    if (!isHere.current) return false;
    setBusy(false);
    // Without an answer nobody knows whether it is good, and what is known already still holds.
    const isKnown = before.light === undefined || light !== undefined;
    if (shape === 'slab' && isKnown && isGood(light)) {
      await keepIt(before, corners);
      return false;
    }
    setTaken({ ...before, corners, isSure: true, light: light ?? before.light });
    return true;
  }

  return (
    <>
      {problem !== undefined && <Note kind="bad" text={problem} />}
      {taken === undefined ? (
        <Shot
          kind={of.kind}
          camera={camera}
          reader={reader}
          hasHints={of.kind === 'slab' && hasCorners && !isBusy}
          isBusy={isBusy}
          onTake={(make) => run(() => look(make))}
        />
      ) : isSecond && taken.corners !== undefined ? (
        <SecondPhoto
          photo={taken.photo}
          corners={taken.corners}
          camera={camera}
          reader={reader}
          onDone={(what, mended, light) => {
            setNews(what);
            if (mended !== undefined) present(mended, { ...taken, light });
            onFirst();
          }}
          onLeave={onFirst}
        />
      ) : (
        <Look
          taken={taken}
          shape={shape}
          reader={reader}
          news={news}
          isBusy={isBusy}
          onMend={() => {
            setNews(undefined);
            onSecond();
          }}
          onTurn={() => turnIt(taken)}
          onCorners={(corners) => setTaken({ ...taken, corners })}
          onFits={(corners) => fit(taken, corners)}
          onSave={() => keepIt(taken, taken.corners)}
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

/** Nobody has to see a slab in such a light before it is saved. */
const isGood = (light: LightCheck | undefined): boolean =>
  light === undefined || (!light.isDark && light.shadow === 'none');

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
  taken: { photo, url, corners, isSure, doubts, light: before },
  shape,
  reader,
  news,
  isBusy,
  onMend,
  onCorners,
  onFits,
  onSave,
  onTurn,
  onAgain,
}: {
  taken: Taken;
  shape: Shape;
  reader: Reader;
  news: News | undefined;
  isBusy: boolean;
  /** A second photo of the same side, for what a light covers on this one. */
  onMend: () => void;
  /** They are turned. */
  onCorners: (corners: Corners) => void;
  /** They are set. Says whether the finished picture is to be seen now. */
  onFits: (corners: Corners) => Promise<boolean>;
  onSave: () => unknown;
  onTurn: () => unknown;
  onAgain: () => void;
}) {
  const [isSetting, setSetting] = useState(!isSure);
  /** Undefined until the finished picture is there. What is said about it is what was done to it. */
  const [made, setMade] = useState<About>();
  const finished = made?.corners === corners ? made : undefined;
  const { covered, light = before } = finished ?? {};
  // Whoever has seen it and wants to set the corners is not told once more.
  const warning = isSetting && isSure ? undefined : lightWarning(light, shape);
  const isDoubtful = warning !== undefined;
  const again = (
    <Button kind={isDoubtful ? 'main' : 'quiet'} isDisabled={isBusy} onTap={onAgain}>
      Take it again
    </Button>
  );
  /** Nobody is stopped, and in bad light the better way comes first. */
  const use = (label: string) => (
    <Button kind={isDoubtful ? 'second' : 'main'} isBusy={isBusy} onTap={onSave}>
      {isDoubtful ? 'Use it anyway' : label}
    </Button>
  );
  // Nobody hears that the light is gone while it can still be seen on the finished picture.
  const isTrue = news?.kind !== 'good' || covered?.length === 0;
  const notes = (isDoubtful ? [...doubts, warning] : doubts).map((text) => (
    <Note key={text} kind="warn" text={text} />
  ));
  if (corners !== undefined && !isSetting) {
    const glare = shape === 'card' && covered !== undefined && covered.length > 0 && (
      <Note
        kind="warn"
        text={`A light covers a part of the card, ${whereIsLight(covered)}. ${TILT_IT}`}
        action={{ label: 'Fix it with a second photo', onTap: onMend }}
      />
    );
    return (
      <>
        {notes}
        {!isDoubtful && light?.shadow === 'lightened' && (
          <p className="muted center" role="status">
            {finished ? LIGHTENED : 'One moment.'}
          </p>
        )}
        {news && isTrue && <Note {...news} />}
        {/* Above the picture, or the buttons cover it on a phone. Below it when a new photo is needed anyway. */}
        {!isDoubtful && glare}
        <Studio
          photo={photo}
          url={url}
          corners={corners}
          shape={shape}
          reader={reader}
          onFinished={setMade}
        />
        <p className="muted center">This is how others will see it.</p>
        {isDoubtful && glare}
        <div className="fit-bar done">
          {isDoubtful && again}
          {use('Looks good')}
          <Button icon="turn" onTap={() => onCorners(turn(corners, photo, shape))}>
            Rotate
          </Button>
          <Button onTap={() => setSetting(true)}>Set the corners</Button>
          {!isDoubtful && again}
        </div>
      </>
    );
  }
  return (
    <>
      {notes}
      {corners ? (
        <CornerEditor
          photo={url}
          size={photo}
          first={corners}
          shape={shape}
          isBusy={isBusy}
          isDoubtful={isDoubtful}
          onFits={async (set) => {
            if (await onFits(set)) setSetting(false);
          }}
        >
          {again}
        </CornerEditor>
      ) : (
        <>
          <img className="look" src={url} alt="What the camera took" />
          <Button icon="turn" onTap={onTurn}>
            Rotate
          </Button>
          <div className="fit-bar">
            {isDoubtful && again}
            {use('Use this photo')}
            {!isDoubtful && again}
          </div>
        </>
      )}
    </>
  );
}
