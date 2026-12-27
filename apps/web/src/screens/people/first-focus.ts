import { type RefObject, useEffect, useRef } from 'react';

/** For a form that takes the place of another one. The button that had the focus is gone with it. */
export function useFirstFocus(isNext: boolean): RefObject<HTMLDivElement | null> {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isNext) place.current?.querySelector('input')?.focus();
  }, [isNext]);
  return place;
}
