'use client';
import { createContext, use } from 'react';

import type { Call } from './api/call.ts';
import type { Auth } from './auth/session.ts';
import type { AppSettings } from './server/settings.ts';

export interface Services {
  /** What the web server says: the name of the app, the address for help. The API has settings of its own, see useSettings(). */
  app: AppSettings;
  auth: Auth;
  call: Call;
}

export const ServicesContext = createContext<Services | undefined>(undefined);

export function useServices(): Services {
  const services = use(ServicesContext);
  if (services === undefined) throw new Error('Outside of the app');
  return services;
}
