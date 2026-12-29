import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { run } from '../run.ts';

/** Why there is no picture. Each has a sentence and a way on, see Viewfinder.tsx. */
export type CameraTrouble =
  | 'blocked'
  | 'missing'
  /** Another app has it. */
  | 'busy'
  /** It was there, and the phone has taken it away. */
  | 'gone';

export function troubleOf(error: unknown): CameraTrouble {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  // NotAllowedError, SecurityError, and a page that may not even ask.
  return 'blocked';
}

/** What TypeScript does not know yet: https://w3c.github.io/mediacapture-image/ */
interface MoreCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  zoom?: { min: number; max: number };
}
type MoreConstraints = MediaTrackConstraintSet & { torch?: boolean; zoom?: number };

const WANTED: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    // As much as there is: a phone cannot come close, so a slab often fills only half of the picture.
    width: { ideal: 3_840 },
    height: { ideal: 2_160 },
    frameRate: { ideal: 30 },
  },
};

/** So long the camera needs to get used to less light. */
const DARK_MS = 400;

export interface Camera {
  state: 'off' | 'opening' | 'on' | CameraTrouble;
  stream: MediaStream | undefined;
  /** Only after a tap, because the phone asks the person. */
  open: () => void;
  /** Gives it back until resume(): for the camera app of the phone, which cannot open while we have it. */
  pause: () => void;
  resume: () => void;
  /** Only when this phone can do it. */
  light: { isOn: boolean; change: () => void } | undefined;
  /** Off, for a photo of something that shines. Resolves when the picture is without it. */
  darken: () => Promise<void>;
  zoom: { isNear: boolean; change: () => void } | undefined;
}

/**
 * The camera at the back of the phone, for as long as the part that calls this is on the page. It is given back when
 * the page is left or the app is put away, and opened again when somebody comes back to it.
 */
export function useCamera(): Camera {
  const [state, setState] = useState<Camera['state']>('off');
  const [stream, setStream] = useState<MediaStream>();
  const [isLight, setLight] = useState(false);
  const [isNear, setNear] = useState(false);
  /** Whether somebody wants to see a picture. */
  const isWanted = useRef(false);
  const present = useRef<{ end: () => void }>(undefined);

  const stop = useCallback((next: Camera['state']) => {
    present.current?.end();
    present.current = undefined;
    setStream(undefined);
    setLight(false);
    setNear(false);
    setState(next);
  }, []);

  const start = useCallback(() => {
    if (present.current !== undefined || document.visibilityState === 'hidden') return;
    let tracks: MediaStreamTrack[] = [];
    let isOver = false;
    const mine = {
      end: () => {
        isOver = true;
        for (const track of tracks) track.stop();
      },
    };
    present.current = mine;
    setState('opening');
    run(async () => {
      try {
        const opened = await navigator.mediaDevices.getUserMedia(WANTED);
        tracks = opened.getTracks();
        // They have left the page while the phone was still asking.
        if (isOver) {
          mine.end();
          return;
        }
        for (const track of tracks) {
          const lose = () => {
            if (!isOver) stop('gone');
          };
          track.addEventListener('ended', lose);
          // A call on an iPhone. Some phones do it for a moment only.
          track.addEventListener('mute', () => setTimeout(() => track.muted && lose(), 1_000));
        }
        setStream(opened);
        setState('on');
      } catch (error) {
        if (!isOver) stop(troubleOf(error));
      }
    });
  }, [stop]);

  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'hidden') {
        if (present.current !== undefined) stop('off');
      } else if (isWanted.current) start();
    };
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      isWanted.current = false;
      present.current?.end();
      present.current = undefined;
    };
  }, [start, stop]);

  const track = stream?.getVideoTracks()[0];
  // Firefox has no list of what a camera can do.
  const can = useMemo(() => (track?.getCapabilities?.() ?? {}) as MoreCapabilities, [track]);
  const set = async (what: MoreConstraints) => track?.applyConstraints({ advanced: [what] });

  return {
    state,
    stream,
    open: () => {
      isWanted.current = true;
      stop('off');
      start();
    },
    pause: () => stop('off'),
    resume: () => {
      if (isWanted.current) start();
    },
    light: can.torch
      ? {
          isOn: isLight,
          change: () =>
            run(async () => {
              await set({ torch: !isLight });
              setLight(!isLight);
            }),
        }
      : undefined,
    darken: async () => {
      if (!isLight) return;
      await set({ torch: false });
      setLight(false);
      await new Promise((resolve) => setTimeout(resolve, DARK_MS));
    },
    zoom:
      can.zoom !== undefined && can.zoom.min <= 1 && can.zoom.max >= 2
        ? {
            isNear,
            change: () =>
              run(async () => {
                await set({ zoom: isNear ? 1 : 2 });
                setNear(!isNear);
              }),
          }
        : undefined,
  };
}
