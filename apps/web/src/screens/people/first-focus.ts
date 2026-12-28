import { type RefObject, useEffect, useRef } from 'react';

/**
 * For a form that takes the place of another one. The button that had the focus is gone with it. The page stays where it
 * is, because what somebody has to read or scan first stands above the field.
 */
export function useFirstFocus(isNext: boolean): RefObject<HTMLDivElement | null> {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isNext) place.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [isNext]);
  return place;
}
