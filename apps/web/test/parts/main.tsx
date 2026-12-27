import '@fontsource-variable/inter/wght.css';
import '../../src/look/tokens.css';
import '../../src/look/components.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { ApiError, type Call } from '../../src/api/call.ts';
import { createQueries } from '../../src/api/queries.ts';
import { createAuth, type Session } from '../../src/auth/session.ts';
import { Questions } from '../../src/parts/ask.tsx';
import { CurrentTab } from '../../src/parts/Frame.tsx';
import { Toasts } from '../../src/parts/toast.tsx';
import { ServicesContext } from '../../src/services.tsx';
import { ANSWERS, me } from './examples.ts';
import { AllParts } from './all-parts.tsx';
import { CardPage, CardsPage, SellPage } from './pages.tsx';

const PAGES = { parts: AllParts, cards: CardsPage, card: CardPage, sell: SellPage };
const query = new URLSearchParams(location.search);
const name = (query.get('page') ?? 'parts') as keyof typeof PAGES; // typed by a developer

const session: Session = {
  accessToken: 'a',
  refreshToken: 'b',
  renewAt: Number.MAX_SAFE_INTEGER,
  endsAt: Number.MAX_SAFE_INTEGER,
  userId: me.id,
};
localStorage.setItem('session', JSON.stringify(session));

const call = (async (route) => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (route in ANSWERS) return ANSWERS[route];
  throw new ApiError(route, 404, { code: 'not_found' });
}) as Call;

const auth = createAuth({ url: '', key: '' });
const app = {
  appEnv: 'local' as const,
  release: 'local',
  appName: 'Show Floor',
  apiUrl: '',
  authUrl: '',
  authKey: '',
  storageOrigin: '',
  sentryDsn: undefined,
  supportEmail: 'help@example.com',
  termsUrl: undefined,
  privacyUrl: undefined,
  turnstileKey: undefined,
  stripeKey: undefined,
};

function Book() {
  const [queries] = useState(createQueries);
  const Page = PAGES[name];
  return (
    <ServicesContext value={{ app, auth, call }}>
      <QueryClientProvider client={queries}>
        <CurrentTab value="cards">
          <Page />
        </CurrentTab>
        <Questions />
        <Toasts />
      </QueryClientProvider>
    </ServicesContext>
  );
}

const root = document.querySelector('#root');
if (root === null) throw new Error('No place for the page');
createRoot(root).render(
  <StrictMode>
    <Book />
  </StrictMode>,
);
