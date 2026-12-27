import { type RefObject, useEffect, useEffectEvent, useState } from 'react';

import type { Code } from '../../capture/accept.ts';
import type { Reader } from '../../capture/reader.ts';
import { NO_LUCK_MS, READ_WIDTHS } from '../../capture/settings.ts';
import { areaOf } from '../../capture/view.ts';
import { run } from '../../run.ts';

/** The next picture of the camera, because the same one three times proves nothing. */
const nextPicture = (video: HTMLVideoElement): Promise<unknown> =>
  new Promise((resolve) => {
    // Older versions of Firefox do not say when it is there.
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(resolve);
    else setTimeout(resolve, 60);
  });

/** Then the reader does not come. */
const TRIES = 4;
const TRY_AGAIN_MS = 500;

interface CodesOptions {
  what: 'slab' | 'box';
  reader: Reader;
  stream: MediaStream | undefined;
  isReading: boolean;
  onCodes: (codes: Code[]) => void;
}

/** Reads the part of the picture that stands on the screen, again and again. */
export function useCodes(
  video: RefObject<HTMLVideoElement | null>,
  { what, reader, stream, isReading, onCodes }: CodesOptions,
) {
  const [state, setState] = useState<'fine' | 'no luck' | 'broken'>('fine');
  const tell = useEffectEvent(onCodes);
  const isOn = isReading && stream !== undefined && state !== 'broken';
  useEffect(() => {
    if (!isOn) return;
    let isOver = false;
    const readOne = async (current: HTMLVideoElement, turn: number) => {
      const { x, y, width, height } = areaOf(
        { width: current.clientWidth, height: current.clientHeight },
        { width: current.videoWidth, height: current.videoHeight },
      );
      const picture = await createImageBitmap(current, x, y, width, height);
      // Larger than 1.5 times shows nothing new.
      const wanted = READ_WIDTHS[turn % READ_WIDTHS.length] ?? width;
      const size = Math.round(Math.min(wanted, width * 1.5));
      return reader.ask('read', { picture, what, width: size });
    };
    const read = async () => {
      let failed = 0;
      for (let turn = 0; ; turn += 1) {
        const { current } = video;
        if (current === null) return;
        await nextPicture(current);
        if (isOver) return;
        try {
          const codes = await readOne(current, turn);
          if (isOver) return;
          failed = 0;
          tell(codes);
        } catch {
          // The first picture can be empty, and the file of the reader can get lost on its way once.
          failed += 1;
          if (isOver) return;
          if (failed === TRIES) {
            setState('broken');
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
        }
      }
    };
    run(read);
    const timer = setTimeout(() => setState('no luck'), NO_LUCK_MS);
    return () => {
      isOver = true;
      clearTimeout(timer);
      setState((present) => (present === 'no luck' ? 'fine' : present));
    };
  }, [isOn, what, reader, video]);
  useEffect(() => {
    if (state !== 'broken') return;
    const tryAgain = () => setState('fine');
    addEventListener('online', tryAgain);
    return () => removeEventListener('online', tryAgain);
  }, [state]);
  return { state, tryAgain: () => setState('fine') };
}
