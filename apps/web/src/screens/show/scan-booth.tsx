'use client';
import '../capture/capture.css';

import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import type { Code } from '../../capture/accept.ts';
import { useCamera } from '../../capture/camera.ts';
import { useReader } from '../../capture/reader.ts';
import { keepReader } from '../../offline/start.tsx';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { replace } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { useCodes } from '../capture/use-codes.ts';
import { Viewfinder } from '../capture/Viewfinder.tsx';
import { handleOnSign } from './sign.ts';

/**
 * The code on the sign of a booth, which every seller can print, names a shop. This finds that shop among the booths of the
 * show and opens its booth. It never opens what stands in a code: that can be anything.
 */
export default function ScanBooth({ id }: { id: string }) {
  const { formerHosts } = useServices().app;
  const camera = useCamera();
  const reader = useReader();
  const video = useRef<HTMLVideoElement>(null);
  const booths = useAnswer('GET /v1/shows/{showId}/booths', { path: { showId: id } });
  /** The shop of the last sign. */
  const [handle, setHandle] = useState<string>();
  const booth = booths.data?.booths.find(({ seller }) => seller.handle === handle);
  // Whoever has opened this page once can use its camera in a hall without Wi-Fi.
  useEffect(() => keepReader(), []);

  const start = useEffectEvent(() => {
    // Whoever has tapped on "Scan a booth" wants the camera. Whoever has loaded this page again is asked first.
    if (navigator.userActivation?.isActive) camera.open();
  });
  useEffect(() => start(), []);

  const codes = useCodes(video, {
    what: 'slab', // which reads square codes too
    reader,
    stream: camera.stream,
    isReading: booth === undefined,
    onCodes: (found: Code[]) => {
      const hosts = [location.host, ...formerHosts];
      for (const { format, text } of found) {
        const next = format === 'QRCode' ? handleOnSign(text, hosts) : undefined;
        if (next === undefined || next === handle) continue;
        navigator.vibrate?.(40);
        setHandle(next);
        return;
      }
    },
  });
  useEffect(() => {
    // In place of the camera, so that the way back leads to the show.
    if (booth !== undefined) replace(`/booths/${booth.id}`);
  }, [booth]);

  // No camera for a show that is not there.
  if (booths.error?.code === 'not_found') {
    return (
      <Frame title="Scan a booth" back="/shows">
        <Refused by={booths} />
      </Frame>
    );
  }
  const isElsewhere = handle !== undefined && booths.data !== undefined && booth === undefined;
  return (
    <Frame title="Scan a booth" back={`/shows/${id}`}>
      <div className="scan-page">
        <Viewfinder camera={camera} video={video}>
          <div className="target code" />
        </Viewfinder>
        <div className="scan-below stack tight">
          <Refused by={booths} />
          {isElsewhere ? (
            <>
              <p role="status">@{handle} has no booth at this show.</p>
              <Button kind="second" href={`/sellers/${handle}`}>
                See the shop
              </Button>
            </>
          ) : codes.state === 'broken' ? (
            <Note
              kind="warn"
              text="The scanner did not load. Go back and type the number, or try again with a connection."
              action={{ label: 'Try again', onTap: codes.tryAgain }}
            />
          ) : (
            <p role="status">
              {codes.state === 'no luck'
                ? 'No luck? Go back and type the number of the booth.'
                : 'Hold the code on the sign of the booth in the frame.'}
            </p>
          )}
        </div>
      </div>
    </Frame>
  );
}
