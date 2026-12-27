'use client';
import { useEffect, useRef } from 'react';

import type { AskedList } from '../api/use-answer.ts';
import { Button } from './Button.tsx';

/** The end of a long list. The next page comes by itself before somebody is there, and with the button otherwise. */
export function More({ list }: { list: AskedList<unknown> }) {
  const end = useRef<HTMLDivElement>(null);
  const { hasMore, isLoadingMore, isMoreMissing, isOld, loadMore } = list;
  // A new page would make the old ones look new.
  const mayLoad = hasMore && !isLoadingMore && !isMoreMissing && !isOld;
  useEffect(() => {
    if (!mayLoad || end.current === null) return;
    const observer = new IntersectionObserver(
      (changes) => {
        // A phone that has other work tells of several at once, and only the last one is true now.
        if (changes.at(-1)?.isIntersecting) loadMore();
      },
      { rootMargin: '150% 0px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [mayLoad, loadMore]);
  if (!hasMore) return null;
  return (
    <div className="more" ref={end}>
      {isMoreMissing && <p role="alert">That did not load.</p>}
      <Button isBusy={isLoadingMore} onTap={loadMore}>
        {isMoreMissing ? 'Try again' : 'Show more'}
      </Button>
    </div>
  );
}
