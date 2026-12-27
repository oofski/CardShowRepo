'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';

import { ApiError, createCall } from './api/call.ts';
import { createAuth } from './auth/session.ts';
import { type Services, ServicesContext } from './services.ts';
import type { AppSettings } from './server/settings.ts';
import { Link } from './ui/router.tsx';

type Screen = ComponentType<{ id: string }>;
const SCREENS: { path: RegExp; load: () => Promise<{ default: Screen }> }[] = [
  { path: /^\/$/, load: () => import('./screens/all-cards.tsx') },
  { path: /^\/sign-in$/, load: () => import('./screens/sign-in.tsx') },
  { path: /^\/listings\/([\w-]+)$/, load: () => import('./screens/listing.tsx') },
  { path: /^\/inventory$/, load: () => import('./screens/inventory.tsx') },
];
const find = (path: string) => SCREENS.find((screen) => screen.path.test(path));
const loaded = new Map<string, Screen>();

function createServices(settings: AppSettings): Services {
  const auth = createAuth({ url: settings.authUrl, key: settings.authKey });
  const call = createCall({ apiUrl: settings.apiUrl, token: auth.token });
  const queries = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        retry: (count, error) =>
          count < 3 &&
          error instanceof ApiError &&
          (error.status === 0 || error.status >= 429) &&
          (error.waitMs ?? 0) <= 60_000,
        retryDelay: (count, error) =>
          (error instanceof ApiError ? error.waitMs : undefined) ??
          1_000 * 2 ** count * (0.5 + Math.random()),
      },
    },
  });
  return { auth, call, queries };
}

export function App({
  settings,
  first = <p>Loading</p>,
}: {
  settings: AppSettings;
  first?: ReactNode;
}) {
  const path = usePathname();
  const [services, setServices] = useState<Services>();
  /** The one that is on the page: the last stays until the next has arrived. No Suspense, because React waits 300 ms after a fallback. */
  const [shown, setShown] = useState<{ path: string; Screen: Screen | undefined }>();
  useEffect(() => {
    setServices(createServices(settings));
    if (process.env.NODE_ENV === 'production')
      navigator.serviceWorker?.register('/sw.js').catch(() => {});
  }, [settings]);
  useEffect(() => {
    let isOver = false;
    const known = loaded.get(path);
    if (known) return setShown({ path, Screen: known });
    void find(path)
      ?.load()
      .then(({ default: Screen }) => {
        if (!isOver) setShown({ path, Screen });
      });
    if (!find(path)) setShown({ path, Screen: undefined });
    return () => {
      isOver = true;
    };
  }, [path]);
  const id = shown === undefined ? '' : (find(shown.path)?.path.exec(shown.path)?.[1] ?? '');
  return (
    <>
      <main>
        {services === undefined || shown === undefined ? (
          first
        ) : (
          <ServicesContext value={services}>
            <QueryClientProvider client={services.queries}>
              {shown.Screen === undefined ? (
                <h1>Not found</h1>
              ) : (
                <shown.Screen key={shown.path} id={id} />
              )}
            </QueryClientProvider>
          </ServicesContext>
        )}
      </main>
      <nav aria-label="Main">
        <Link href="/">Cards</Link>
        <Link href="/inventory">Inventory</Link>
        <Link href="/sign-in">Me</Link>
      </nav>
    </>
  );
}
