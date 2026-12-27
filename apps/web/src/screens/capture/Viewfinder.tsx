'use client';
import { type ReactNode, type RefObject, useEffect, useState } from 'react';

import { type Camera, type CameraTrouble, hasLittleRoom } from '../../capture/camera.ts';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { run } from '../../run.ts';
import './capture.css';

const TROUBLES: Record<CameraTrouble, string> = {
  blocked:
    'The camera is blocked for this app. Allow it in the settings of your phone, or use the phone’s own camera.',
  missing: 'We cannot find a camera here.',
  busy: 'Another app is using the camera. Close it and try again.',
  gone: 'The camera has stopped. Another app may need it.',
};

function play(video: HTMLVideoElement, stream: MediaStream): void {
  video.srcObject = stream;
  video.play().catch(() => {}); // it has gone from the page again
}

interface ViewfinderProps {
  camera: Camera;
  video: RefObject<HTMLVideoElement | null>;
  /** Light and Zoom lie over the picture. false: the page has them somewhere else. */
  hasTools?: boolean;
  /** What lies over the picture, such as a frame. */
  children?: ReactNode;
}

/** What the camera sees, or why there is nothing to see. */
export function Viewfinder({ camera, video, hasTools = true, children }: ViewfinderProps) {
  const { state, stream } = camera;
  useEffect(() => {
    if (video.current !== null && stream !== undefined) play(video.current, stream);
  }, [stream, video]);

  const isTrouble = state !== 'off' && state !== 'opening' && state !== 'on';
  return (
    <div className="finder">
      {stream && (
        <>
          <video ref={video} playsInline muted aria-label="What the camera sees" />
          {children}
          {hasTools && (
            <div className="finder-tools">
              <Light camera={camera} />
              <Zoom camera={camera} />
            </div>
          )}
        </>
      )}
      {!stream && (
        <div className="finder-off stack tight">
          {state === 'opening' && <p role="status">One moment. Your phone may ask you first.</p>}
          {isTrouble && <p role="alert">{TROUBLES[state]}</p>}
          {state !== 'opening' && (
            <Button kind="second" icon="camera" onTap={camera.open}>
              {isTrouble ? 'Try again' : 'Open the camera'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Only on a phone that has one. */
export function Light({ camera: { light } }: { camera: Camera }) {
  return light && <IconButton icon="light" label="Light" isOn={light.isOn} onTap={light.change} />;
}

export function Zoom({ camera: { zoom } }: { camera: Camera }) {
  return (
    zoom && (
      <button type="button" className="icon-button" onClick={zoom.change}>
        <span>
          <span className="sr">Zoom </span>
          {zoom.isNear ? '2x' : '1x'}
        </span>
      </button>
    )
  );
}

/** Before somebody has taken twenty photos that the phone cannot keep. */
export function NearlyFull() {
  const [isFull, setFull] = useState(false);
  useEffect(() => {
    run(async () => setFull(await hasLittleRoom()));
  }, []);
  return (
    isFull && <Note kind="warn" text="This phone is nearly full, so it may not keep your photos." />
  );
}
