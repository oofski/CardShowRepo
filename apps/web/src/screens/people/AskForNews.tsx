'use client';
import { lazy, Suspense } from 'react';

import { loadLater } from '../../later.ts';
import type { AskForNewsProps } from './PhoneNews.tsx';

const Question = lazy(() =>
  loadLater(async () => ({ default: (await import('./PhoneNews.tsx')).AskForNews })),
);

/** The question of PhoneNews.tsx. Its file only comes once somebody has done what the question is about. */
export const AskForNews = (props: AskForNewsProps) => (
  <Suspense>
    <Question {...props} />
  </Suspense>
);
