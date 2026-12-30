'use client';
import { useEffect, useRef } from 'react';

import type { AskedList } from '../api/use-answer.ts';
import { Button } from './Button.tsx';

interface MoreProps {
  list: AskedList<unknown>;
  /** Where "Show more" can be about something else. */
  label?: string;
  /** Does not wait until somebody comes near: in a list to choose from nobody sees that it goes on. */
  isAtOnce?: boolean;
}

/** The end of a long list. The next page comes by itself before somebody is there, and with the button otherwise. */
export function More({ list, label = 'Show more', isAtOnce = false }: MoreProps) {
  const end = useRef<HTMLDivElement>(null);
  const { hasMore, isLoadingMore, isMoreMissing, isOld, loadMore } = list;
  // A new page would make the old ones look new.
  const mayLoad = hasMore && !isLoadingMore && !isMoreMissing && !isOld;
  useEffect(() => {
    if (!mayLoad || end.current === null) return;
    if (isAtOnce) return loadMore();
    const observer = new IntersectionObserver(
      (changes) => {
        // A phone that has other work tells of several at once, and only the last one is true now.
        if (changes.at(-1)?.isIntersecting) loadMore();
      },
      { rootMargin: '150% 0px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [mayLoad, loadMore, isAtOnce]);
  if (!hasMore) return null;
  return (
    <div className="more" ref={end}>
      {isMoreMissing && <p role="alert">That did not load.</p>}
      <Button kind="second" isBusy={isLoadingMore} onTap={loadMore}>
        {isMoreMissing ? 'Try again' : label}
      </Button>
    </div>
  );
}
