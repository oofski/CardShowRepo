'use client';
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

import { Icon } from '../../parts/icons.tsx';
import { Button } from '../../parts/Button.tsx';
import { BOOTH_FIELD, Dock } from '../../public/ShowParts.tsx';
import { cameBack, Link } from '../../router.tsx';

export interface Typed {
  text: string;
  /** The keys have letters. They begin with digits, because a booth has a number. */
  hasLetters: boolean;
  /** Somebody looks for a booth, and the rest of the page gives way. */
  isOn: boolean;
}

interface FindDockProps {
  showId: string;
  typed: Typed;
  onTyped: (change: Partial<Typed>) => void;
  /** The key Enter. Missing as long as the show is not there yet. */
  onEnter?: (text: string) => void;
}

/** What somebody does with one thumb: type the number of a booth, look up a slab, scan the sign of a booth. */
export function FindDock({ showId, typed, onTyped, onEnter }: FindDockProps) {
  const { text, hasLetters, isOn } = typed;
  const field = useRef<HTMLInputElement>(null);
  const dock = useRef<HTMLElement>(null);
  useAboveKeys(dock, isOn);
  const begin = useEffectEvent(() => {
    // Somebody has begun to type before the app was there. Whoever comes back from a booth only looks.
    if (isOn && !cameBack()) field.current?.focus();
  });
  // In the same moment in which the field before it goes, so that the keys stay and no digit gets lost.
  useLayoutEffect(() => begin(), []);

  function change(): void {
    // The same field with other keys. An iPhone changes them only when the field gets the focus anew, and shows them only
    // when that happens within the tap.
    flushSync(() => onTyped({ hasLetters: !hasLetters, isOn: true }));
    field.current?.blur();
    field.current?.focus();
  }
  function close(): void {
    onTyped({ text: '', hasLetters: false, isOn: false });
    field.current?.blur();
  }
  const label = hasLetters ? 'Shop or card' : 'Booth number';
  return (
    <Dock ref={dock} showId={showId} a={Link} isTyping={isOn}>
      <form
        className="search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim() !== '') onEnter?.(text.trim());
        }}
      >
        <Icon name="search" />
        <input
          ref={field}
          id={BOOTH_FIELD}
          type="text"
          inputMode={hasLetters ? 'text' : 'numeric'}
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          aria-label={label}
          placeholder={label}
          value={text}
          onFocus={() => onTyped({ isOn: true })}
          onChange={(event) => onTyped({ text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close();
          }}
        />
        <button type="button" className="show-letters" onClick={change}>
          {hasLetters ? 'Booth number' : 'Shop or card'}
        </button>
      </form>
      {isOn && <Button onTap={close}>Cancel</Button>}
    </Dock>
  );
}

/**
 * The keys of an iPhone lie over the page, and what is fixed at its lower end stays behind them. So this says how much they
 * cover. Android makes the page smaller by itself (interactiveWidget in layout.tsx), and then it is nothing.
 */
function useAboveKeys(dock: RefObject<HTMLElement | null>, isOn: boolean): void {
  useEffect(() => {
    const view = window.visualViewport;
    const page = dock.current?.parentElement;
    if (!isOn || view === null || !page) return;
    const measure = () => {
      const covered = window.innerHeight - view.height - view.offsetTop;
      page.style.setProperty('--keys', `${Math.max(0, Math.round(covered))}px`);
    };
    measure();
    view.addEventListener('resize', measure);
    view.addEventListener('scroll', measure);
    return () => {
      view.removeEventListener('resize', measure);
      view.removeEventListener('scroll', measure);
    };
  }, [isOn, dock]);
}
