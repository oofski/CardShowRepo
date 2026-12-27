import { type RefObject, useEffect, useRef } from 'react';

/**
 * Whether a form is still on the page when its answer comes. Whoever has closed it meanwhile does something else by
 * now, and must not be taken to another page or lose what they have opened since.
 */
export function useIsHere(): RefObject<boolean> {
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  return isHere;
}
