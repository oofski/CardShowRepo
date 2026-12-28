'use client';
import type { ReactNode } from 'react';

import type { Camera } from '../../capture/camera.ts';
import type { AddEntry } from '../../offline/entries.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Note } from '../../parts/Note.tsx';
import { PhoneFull } from '../stock/PhoneFull.tsx';
import { askedText } from './Amounts.tsx';
import { PickPhoto } from './PickPhoto.tsx';
import type { useCodes } from './use-codes.ts';

const WHERE = {
  slab: 'Hold the code of the slab in the frame. On most slabs it is on the back.',
  box: 'Hold the barcode of the box in the frame.',
};
/** The last ones, so that somebody sees that all went well. */
const SHOWN = 3;

interface LookingProps {
  what: 'slab' | 'box';
  codes: ReturnType<typeof useCodes>;
  camera: Camera;
  /** One that the phone's camera has taken is looked at. */
  hasPhoto: boolean;
  onPhoto: (file: File) => unknown;
  added: readonly AddEntry[];
  children?: ReactNode;
}

/** While the camera looks for the next code. */
export function Looking({ what, codes, camera, hasPhoto, onPhoto, added, children }: LookingProps) {
  return (
    <>
      <PhoneFull />
      {hasPhoto ? (
        <p role="status">Looking at the photo.</p>
      ) : codes.state === 'broken' ? (
        <Note
          kind="warn"
          text="The scanner did not load. Type the number, or try again with a connection."
          action={{ label: 'Try again', onTap: codes.tryAgain }}
        />
      ) : (
        <p role="status">
          {codes.state === 'no luck' ? 'No luck? Type the number that you see.' : WHERE[what]}
        </p>
      )}
      <PickPhoto
        label="Use the phone’s camera"
        isCamera
        onOpen={camera.pause}
        onCancel={camera.resume}
        onPick={(file) => {
          camera.resume();
          return onPhoto(file);
        }}
      />
      {added.length > 0 && (
        <ul className="rows" aria-label="Just added">
          {added
            .slice(-SHOWN)
            .toReversed()
            .map(({ id, title, body }) => (
              <CardRow key={id} item={title}>
                <span className="muted">
                  {[body.slab?.grade, askedText(body.priceCents)].filter(Boolean).join(' · ')}
                </span>
              </CardRow>
            ))}
        </ul>
      )}
      {children}
    </>
  );
}
