import type { QueryClient } from '@tanstack/react-query';
import { createContext, use, useSyncExternalStore } from 'react';

import type { Call } from './api/call.ts';
import type { Auth, Session } from './auth/session.ts';

export interface Services {
  auth: Auth;
  call: Call;
  queries: QueryClient;
}
export const ServicesContext = createContext<Services | undefined>(undefined);
export function useServices(): Services {
  const services = use(ServicesContext);
  if (services === undefined) throw new Error('Outside of the app');
  return services;
}
export function useSession(): Session | undefined {
  const { auth } = useServices();
  return useSyncExternalStore(
    (listener) => auth.subscribe(listener),
    () => auth.read(),
    () => undefined,
  );
}
