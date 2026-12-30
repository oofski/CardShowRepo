'use client';
import type { Corners } from '@app/domain';
import type { LightCheck } from '@app/slab';
import { useState } from 'react';

import { otherText } from '../../api/refusals.ts';
import type { Camera } from '../../capture/camera.ts';
import type { Reader } from '../../capture/reader.ts';
import { ANSWER_MS } from '../../capture/settings.ts';
import { NoPhoto, type Shrunk } from '../../capture/shrink.ts';
import { useIsHere } from '../../here.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { report } from '../../report.ts';
import { run } from '../../run.ts';
import { within } from '../../within.ts';
import './capture.css';
import { lightWarning, NOT_MENDED, TILT_IT } from './photo-text.ts';
import { Shot } from './Shot.tsx';

/** What came of the second photo. */
export interface News {
  kind: 'good' | 'warn';
  text: string;
}

interface SecondPhotoProps {
  /** The first one, and where the card is on it. */
  photo: Shrunk;
  corners: Corners;
  camera: Camera;
  reader: Reader;
  /** `mended`: the first photo without the light, and how it is lit. Undefined when the second one could not help. */
  onDone: (news: News, mended?: Shrunk, light?: LightCheck) => void;
  /** Back to the finished picture of the first photo. */
  onLeave: () => void;
}

/**
 * Takes the same side of a card once more. The second photo only gives what lies under the light, and what goes out is
 * still the first one. Whoever leaves has lost nothing.
 */
export function SecondPhoto({ photo, corners, camera, reader, onDone, onLeave }: SecondPhotoProps) {
  const [isBusy, setBusy] = useState(false);
  /** Why it has to be taken once more. */
  const [problem, setProblem] = useState<{ kind: 'warn' | 'bad'; text: string }>();
  const isHere = useIsHere();

  async function mend(make: () => Promise<Shrunk>): Promise<void> {
    if (isBusy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const { file, exposure: secondExposure } = await make();
      const [picture, second] = [
        await createImageBitmap(photo.file),
        await createImageBitmap(file),
      ];
      const { exposure } = photo;
      const input = { picture, corners, exposure, second, secondExposure };
      const mended = await within(ANSWER_MS, reader.ask('mend', input));
      if (!isHere.current) return;
      const { light } = mended;
      if ('problem' in mended) {
        // Nothing is lightened on this one, so every shadow counts.
        const seen = light.shadow === 'none' ? light : ({ ...light, shadow: 'left' } as const);
        const text = lightWarning(seen, 'card');
        if (text === undefined) return onDone({ kind: 'warn', text: NOT_MENDED[mended.problem] });
        setProblem({ kind: 'warn', text });
        setBusy(false);
        return;
      }
      const whole = { ...photo, ...mended.photo };
      if (mended.covered.length > 0) {
        const text = 'The picture is better, and some of the light is still there.';
        onDone({ kind: 'warn', text }, whole, light);
      } else onDone({ kind: 'good', text: 'The light is gone.' }, whole, light);
    } catch (error) {
      if (error instanceof NoPhoto) {
        setProblem({ kind: 'bad', text: otherText('photo', error.problem) });
      } else {
        report(error);
        setProblem({ kind: 'bad', text: 'That did not work. Try it once more.' });
      }
      setBusy(false);
    }
  }
  return (
    <div className="second-photo stack">
      {problem !== undefined && <Note {...problem} />}
      <Shot
        kind="card"
        camera={camera}
        reader={reader}
        hasHints={false}
        isBusy={isBusy}
        advice={`Take the same side once more. ${TILT_IT}`}
        onTake={(make) => run(() => mend(make))}
      />
      <Button isDisabled={isBusy} onTap={onLeave}>
        Go on without it
      </Button>
    </div>
  );
}
