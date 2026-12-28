'use client';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import { Icon } from '../../parts/icons.tsx';
import { run } from '../../run.ts';
import { useUnsavedChoice } from '../../unsaved.ts';
import './capture.css';

interface PickPhotoProps {
  label: string;
  /** Opens the camera app of the phone, and not its photos. */
  isCamera?: boolean;
  isDisabled?: boolean;
  /** Before the phone shows its own camera or its photos. */
  onOpen?: () => void;
  onPick: (file: File) => unknown;
  /** They came back without one. */
  onCancel?: () => void;
}

/** A photo from the phone. */
export function PickPhoto({
  label,
  isCamera = false,
  isDisabled = false,
  onOpen,
  onPick,
  onCancel,
}: PickPhotoProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  /** The camera of the phone is in front, and this page is out of sight. */
  const [isOpen, setOpen] = useState(false);
  useUnsavedChoice(isOpen);
  const cancel = useEffectEvent(() => {
    setOpen(false);
    onCancel?.();
  });
  useEffect(() => {
    // React only knows this event of dialogs.
    const { current } = input;
    const listener = () => cancel();
    current?.addEventListener('cancel', listener);
    return () => current?.removeEventListener('cancel', listener);
  }, []);
  return (
    <div className="pick-file">
      <input
        ref={input}
        id={id}
        type="file"
        // Only so an iPhone hands over a JPEG and not its own format.
        accept="image/jpeg"
        capture={isCamera ? 'environment' : undefined}
        disabled={isDisabled}
        onClick={() => {
          setOpen(true);
          onOpen?.();
        }}
        onChange={({ target }) => {
          setOpen(false);
          const [file] = target.files ?? [];
          target.value = ''; // so that the same photo can be chosen once more
          if (file !== undefined) run(() => onPick(file));
        }}
      />
      <label className="button" htmlFor={id}>
        <Icon name={isCamera ? 'camera' : 'grid'} />
        {label}
      </label>
    </div>
  );
}
