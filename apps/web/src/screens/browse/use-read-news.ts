'use client';
import { useEffect, useEffectEvent } from 'react';

import { useSend } from '../../api/use-send.ts';
import { useNewsCount } from '../../parts/Frame.tsx';
import { run } from '../../run.ts';

/** Somebody who opens a page has read the news about it. Without any news nothing is sent. */
export function useReadNews(about: string): void {
  const hasNews = (useNewsCount()?.unread ?? 0) > 0;
  const { send } = useSend('POST /v1/notifications/read', {
    refresh: ['GET /v1/notifications/count', 'GET /v1/notifications'],
  });
  const read = useEffectEvent(() => run(() => send({ body: { about } })));
  useEffect(() => {
    if (hasNews) read();
  }, [hasNews, about]);
}
