'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import './api/all-refusals.ts';
import { loadChanged } from './api/queries.ts';
import { takeWish } from './auth/steps.ts';
import { useCopy } from './offline/copy.ts';
import { useNewsOnPhone } from './offline/push.ts';
import { useSending } from './offline/sender.ts';
import { keepReader } from './offline/start.tsx';
import { useNewsCount } from './parts/Frame.tsx';
import { useCollection, useShop, useWho } from './person.tsx';
import { run } from './run.ts';
import { useServices } from './services.tsx';

/** What can be different when there is news. */
const NEWS_ABOUT = [
  'GET /v1/follows',
  'GET /v1/deals',
  'GET /v1/offers/{offerId}',
  'GET /v1/sales',
  'GET /v1/sales/{saleId}',
  'GET /v1/bids',
  'GET /v1/seller/bids',
  'GET /v1/threads',
  'GET /v1/threads/{threadId}/messages',
  'GET /v1/notifications',
  'GET /v1/follows/ids',
] as const;

/** What goes on whatever screen is open. It comes right after the first page, which is there sooner without it. */
export function Background() {
  const { call } = useServices();
  const queries = useQueryClient();
  const isIn = useWho().state === 'account';
  const [hasShop, hasCollection] = [useShop() !== undefined, useCollection() !== undefined];
  const unread = useNewsCount()?.unread;
  const known = useRef(unread);
  useNewsOnPhone();
  useCopy(); // so that a seller has their cards in the hall, whatever they have looked at before
  useSending();

  useEffect(() => {
    if (known.current !== undefined && known.current !== unread) {
      run(() => loadChanged(queries, NEWS_ABOUT));
    }
    known.current = unread;
  }, [unread, queries]);

  useEffect(() => {
    if (hasShop || hasCollection) keepReader();
  }, [hasShop, hasCollection]);

  useEffect(() => {
    const wish = isIn ? takeWish('follow') : undefined;
    if (wish === undefined) return;
    const { what: _what, ...body } = wish;
    call('POST /v1/follows', { body })
      .then(() => loadChanged(queries, ['GET /v1/follows/ids']))
      .catch(() => {}); // the heart stays empty, and the person sees it
  }, [isIn, call, queries]);
  return null;
}
