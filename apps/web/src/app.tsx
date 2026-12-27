'use client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';

import { ApiError, createCall } from './api/call.ts';
import { createAuth } from './auth/session.ts';
import { loadNewVersion, Start } from './offline/start.tsx';
import { report, startReports } from './report.ts';
import { type Services, ServicesContext } from './services.ts';
import type { AppSettings } from './server/settings.ts';
import { Link } from './ui/router.tsx';

type Screen = ComponentType<{ id: string }>;
const SCREENS: { path: RegExp; load: () => Promise<{ default: Screen }> }[] = [
  { path: /^\/(?:cards)?$/, load: () => import('./screens/all-cards.tsx') },
  { path: /^\/sign-in$/, load: () => import('./screens/sign-in.tsx') },
  { path: /^\/listings\/([\w-]+)$/, load: () => import('./screens/listing.tsx') },
  { path: /^\/inventory$/, load: () => import('./screens/inventory.tsx') },
];
const find = (path: string) => SCREENS.find((screen) => screen.path.test(path));
const loaded = new Map<string, Screen>();

function createServices(settings: AppSettings): Services {
  const auth = createAuth({ url: settings.authUrl, key: settings.authKey });
  const call = createCall({ apiUrl: settings.apiUrl, token: (refused) => auth.token(refused) });
  const queries = new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        if (error instanceof ApiError && error.status === 426) loadNewVersion().catch(report);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        retry: (count, error) =>
          !(error instanceof ApiError && error.status === 426) &&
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
    startReports({ settings, screen: () => find(location.pathname)?.path.source ?? '' });
    // oxlint-disable-next-line react/set-state-in-effect -- the skeleton of the shell
    setServices(createServices(settings));
  }, [settings]);
  useEffect(() => {
    let isOver = false;
    const known = loaded.get(path);
    // oxlint-disable-next-line react/set-state-in-effect -- the skeleton of the shell
    if (known) return setShown({ path, Screen: known });
    find(path)
      ?.load()
      .then(({ default: Screen }) => {
        if (!isOver) setShown({ path, Screen });
      })
      .catch(report);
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
      <Start
        canReload={() =>
          [...document.querySelectorAll('input')].every((field) => field.value === '')
        }
      />
      <nav aria-label="Main">
        <Link href="/">Cards</Link>
        <Link href="/shows">Booths</Link>
        <Link href="/inventory">Inventory</Link>
        <Link href="/sign-in">Me</Link>
      </nav>
    </>
  );
}
