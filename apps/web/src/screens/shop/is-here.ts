import { useEffect, useRef } from 'react';

/**
 * Whether the page is still open when an answer comes. Whoever has gone on to another one must not be asked something
 * about it there, or be taken away from there.
 */
export function useIsHere(): () => boolean {
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  return () => isHere.current;
}

/** The `ref` of a heading that comes in place of the button with the focus, so that a screen reader goes on there. */
export const takeFocus = (heading: HTMLElement | null): void => heading?.focus();
