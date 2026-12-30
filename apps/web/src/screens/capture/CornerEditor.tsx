'use client';
import type { Corners } from '@app/domain';
import { areUsable, plateSize, type Shape } from '@app/slab';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';

import { matrixFor, moveCorner, PREVIEW, type Size, turn } from '../../capture/corners.ts';
import { Button } from '../../parts/Button.tsx';
import './capture.css';

const NAMES = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
/** How much larger the loupe shows the photo than the page does, and how wide it is. */
const LOUPE = { times: 2.5, size: 120 };
/** Above the finger, or it would lie under it. */
const ABOVE = 130;
const STEPS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface CornerEditorProps {
  /** The address of the photo. */
  photo: string;
  /** In its own pixels, as the corners are. */
  size: Size;
  first: Corners;
  /** 'card': one without a case. */
  shape?: Shape;
  isBusy?: boolean;
  /** The other way to go on is the better one, and comes first. */
  isDoubtful?: boolean;
  onFits: (corners: Corners) => unknown;
  /** Another way to go on. */
  children?: ReactNode;
}

/**
 * A person puts the four corners of a slab where they belong, with a finger or with the arrow keys, and sees at once how
 * it looks when it is straight. The server makes the picture itself.
 */
export function CornerEditor({
  photo,
  size,
  first,
  shape = 'slab',
  isBusy = false,
  isDoubtful = false,
  onFits,
  children,
}: CornerEditorProps) {
  const [corners, setCorners] = useState(first);
  /** The corner under the finger, and how many pixels of the page there are for each one of the photo. */
  const [active, setActive] = useState<{ index: number; scale: number }>();
  const [isWrong, setWrong] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  /** Where in the photo, seen from the corner, the finger has touched its handle. */
  const grip = useRef<readonly [number, number]>([0, 0]);

  /** Pixels of the page for each one of the photo. */
  const scaleNow = () => (stage.current?.clientWidth ?? size.width) / size.width;
  function pointAt({ clientX, clientY }: PointerEvent): readonly [number, number] {
    const { left = 0, top = 0 } = stage.current?.getBoundingClientRect() ?? {};
    const scale = scaleNow();
    return [(clientX - left) / scale, (clientY - top) / scale];
  }
  function move(index: number, to: readonly [number, number]): void {
    setWrong(false);
    setCorners((present) => moveCorner(present, index, to, size));
  }
  function take(event: PointerEvent, index: number): void {
    event.currentTarget.setPointerCapture(event.pointerId);
    const [x, y] = pointAt(event);
    const [cornerX, cornerY] = corners[index] ?? [x, y];
    grip.current = [x - cornerX, y - cornerY];
    setActive({ index, scale: scaleNow() });
  }
  function drag(event: PointerEvent, index: number): void {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const [x, y] = pointAt(event);
    move(index, [x - grip.current[0], y - grip.current[1]]);
  }
  function push(event: KeyboardEvent, index: number): void {
    const step = STEPS[event.key];
    const corner = corners[index];
    if (step === undefined || corner === undefined) return;
    event.preventDefault(); // the page would move
    const far = (Math.max(size.width, size.height) / 600) * (event.shiftKey ? 8 : 1);
    move(index, [corner[0] + step[0] * far, corner[1] + step[1] * far]);
  }
  const plate = plateSize(corners, size, shape);
  const small = { width: PREVIEW.width, height: (PREVIEW.width * plate.height) / plate.width };
  const percent = ([x, y]: readonly [number, number]) => ({
    left: `${(x / size.width) * 100}%`,
    top: `${(y / size.height) * 100}%`,
  });

  return (
    <div className="stack">
      <div className="fit-head">
        <div className="stack tight">
          <p>Put each point on a corner of the {shape}. The small picture shows the result.</p>
          <div>
            <Button icon="turn" onTap={() => setCorners(turn(corners, size, shape))}>
              Rotate
            </Button>
          </div>
        </div>
        <div
          className="straight"
          style={{ height: small.height }}
          role="img"
          aria-label={`The ${shape}, cut out and straight`}
        >
          <img
            src={photo}
            alt=""
            draggable={false}
            width={size.width}
            height={size.height}
            style={{ transform: matrixFor(corners, small) }}
          />
        </div>
      </div>
      <div
        ref={stage}
        className="stage"
        style={{
          aspectRatio: `${size.width} / ${size.height}`,
          maxWidth: `calc(48svh * ${size.width / size.height})`,
        }}
      >
        <img src={photo} alt="What the camera took" draggable={false} />
        <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
          {['under', 'over'].map((line) => (
            <polygon key={line} points={corners.map((point) => point.join()).join(' ')} />
          ))}
        </svg>
        {corners.map((corner, index) => (
          <button
            key={NAMES[index]}
            type="button"
            className="grip"
            aria-label={`${NAMES[index]} corner of the ${shape}. Move it with the arrow keys.`}
            style={percent(corner)}
            onPointerDown={(event) => take(event, index)}
            onPointerMove={(event) => drag(event, index)}
            onPointerUp={() => setActive(undefined)}
            onPointerCancel={() => setActive(undefined)}
            onFocus={(event) => {
              if (event.currentTarget.matches(':focus-visible')) {
                setActive({ index, scale: scaleNow() });
              }
            }}
            onBlur={() => setActive(undefined)}
            onKeyDown={(event) => push(event, index)}
          />
        ))}
        {active && (
          <Loupe photo={photo} size={size} at={corners[active.index]} scale={active.scale} />
        )}
      </div>
      {isWrong && (
        <p className="problem" role="alert">
          This is not the shape of a {shape}. Put each point on a corner
          {shape === 'slab' && ', and turn it until its label is at the top'}.
        </p>
      )}
      <div className="fit-bar">
        {isDoubtful && children}
        <Button
          kind={isDoubtful ? 'second' : 'main'}
          isBusy={isBusy}
          onTap={() => {
            const isRight = areUsable(corners, size, shape);
            setWrong(!isRight);
            return isRight && onFits(corners);
          }}
        >
          It fits
        </Button>
        {!isDoubtful && children}
      </div>
    </div>
  );
}

function Loupe({
  photo,
  size,
  at,
  scale,
}: {
  photo: string;
  size: Size;
  at: readonly [number, number] | undefined;
  scale: number;
}) {
  if (at === undefined) return null;
  const [x, y] = at;
  const large = scale * LOUPE.times;
  const half = LOUPE.size / 2;
  // At the upper edge there is no room above the finger, so it goes beside it.
  const isBeside = y * scale < ABOVE + half;
  const side = x * scale > (size.width * scale) / 2 ? -1 : 1;
  const left = x * scale - half + (isBeside ? side * ABOVE : 0);
  const top = isBeside ? Math.max(0, y * scale - half) : y * scale - ABOVE - half;
  return (
    <div
      className="loupe"
      aria-hidden="true"
      style={{
        width: LOUPE.size,
        height: LOUPE.size,
        left: Math.min(size.width * scale - LOUPE.size, Math.max(0, left)),
        top,
        backgroundImage: `url("${photo}")`,
        backgroundSize: `${size.width * large}px ${size.height * large}px`,
        backgroundPosition: `${half - x * large}px ${half - y * large}px`,
      }}
    />
  );
}
