'use client';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import type { Camera } from '../../capture/camera.ts';
import { readExposure } from '../../capture/exposure.ts';
import { type Hint, hintFor } from '../../capture/hints.ts';
import type { Reader } from '../../capture/reader.ts';
import { HINT_EVERY_MS, LONG_SIDE } from '../../capture/settings.ts';
import { type Area, shrink, type Shrunk, toJpeg } from '../../capture/shrink.ts';
import { areaOf } from '../../capture/view.ts';
import { Button } from '../../parts/Button.tsx';
import { PhoneFull } from '../stock/PhoneFull.tsx';
import './capture.css';
import { PickPhoto } from './PickPhoto.tsx';
import { Light, Viewfinder, Zoom } from './Viewfinder.tsx';

interface ShotProps {
  kind: 'slab' | 'card' | 'box';
  camera: Camera;
  reader: Reader;
  hasHints: boolean;
  isBusy: boolean;
  /** What to do, when it is not the first photo of this side. */
  advice?: string;
  onTake: (make: () => Promise<Shrunk>) => void;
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

/** The camera with a frame, a word about what to do, and the ways to a photo without it. */
export function Shot({ kind, camera, reader, hasHints, isBusy, advice, onTake }: ShotProps) {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const areaNow = useCallback(() => shownArea(video.current, frame.current), []);
  const hint = useHint(video, areaNow, { camera, reader, isOn: hasHints });

  function shoot(): void {
    const [{ current }, area] = [video, areaNow()];
    if (current === null || area === undefined) return;
    onTake(async () => {
      if (kind !== 'box') await camera.darken();
      return toJpeg(current, area);
    });
  }
  const fromFile = (file: File) =>
    onTake(async () => {
      const exposure = await readExposure(file);
      return { ...(await shrink(file, LONG_SIDE)), ...(exposure && { exposure }) };
    });
  const isLit = kind !== 'box' && camera.light?.isOn === true;
  return (
    <>
      <PhoneFull />
      {advice !== undefined && <p>{advice}</p>}
      <div className="finder-photo">
        <Viewfinder camera={camera} video={video} hasTools={false}>
          {kind !== 'box' && (
            <div ref={frame} className={`target ${kind}${hint?.isGood ? ' fits' : ''}`} />
          )}
        </Viewfinder>
      </div>
      {camera.state === 'on' && (
        <>
          <div className="hint-line">
            <Light camera={camera} {...(kind !== 'box' && { about: WHITE_SPOTS })} />
            <p role="status">{isBusy ? LOOKING : isLit ? LIT : (hint?.text ?? FIRST[kind])}</p>
            <Zoom camera={camera} />
          </div>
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
      {isBusy && camera.state !== 'on' && <p role="status">{LOOKING}</p>}
    </>
  );
}
const LOOKING = 'Looking at the photo.';
const WHITE_SPOTS = 'It makes white spots on cards.';
const LIT = `${WHITE_SPOTS} It goes off for the photo.`;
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
