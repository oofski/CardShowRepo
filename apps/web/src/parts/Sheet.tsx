'use client';
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';

import { IconButton } from './Button.tsx';

interface SheetProps {
  title: string;
  isOpen: boolean;
  /** The person wants it closed: with the X, the key Escape, a tap beside it, or the back button of an Android phone. */
  onClose: () => void;
  /** Stays at its lower edge, for the main button. */
  bar?: ReactNode;
  children: ReactNode;
}

/**
 * Comes up over the page. The browser keeps the focus inside, and gives it back to where it was. The children are only
 * there while it is open. So write a form with its useSend() as a component of its own: then it begins anew each time.
 */
export function Sheet({ title, isOpen, onClose, bar, children }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const isBeside = useRef(false);
  const id = useId();
  // Before the page is drawn, and before a sheet that goes with its page is taken away: only then the focus goes back.
  useLayoutEffect(() => {
    const present = dialog.current;
    if (!isOpen || present === null) return;
    present.showModal();
    heading.current?.focus(); // and not the X, so that a screen reader begins with the title
    return () => present.close();
  }, [isOpen]);
  return (
    // The tap beside it is one more way. The X and the key Escape are there for everybody.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialog}
      className="sheet"
      aria-labelledby={id}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return; // a file field in it says the same
        event.preventDefault(); // isOpen closes it
        onClose();
      }}
      onClose={(event) => {
        if (event.target !== event.currentTarget) return; // a sheet that was opened from this one
        // A browser does not have to ask before it closes one. When we have closed it ourselves and it is open again, as
        // for one question after another, this comes late.
        if (isOpen && !event.currentTarget.open) onClose();
      }}
      // Whoever marks text with a mouse can let go beside the sheet. That is no tap beside it.
      onPointerDown={(event) => {
        isBeside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (isBeside.current && event.target === event.currentTarget) onClose();
      }}
    >
      {isOpen && (
        <div className="sheet-inside">
          <header className="sheet-top">
            <h2 ref={heading} id={id} tabIndex={-1}>
              {title}
            </h2>
            <IconButton icon="close" label="Close" onTap={onClose} />
          </header>
          <div className="sheet-body stack">{children}</div>
          {bar && <footer className="sheet-bar">{bar}</footer>}
        </div>
      )}
    </dialog>
  );
}
