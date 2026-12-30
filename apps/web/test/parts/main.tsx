import '@fontsource-variable/hanken-grotesk/wght.css';
import '../../src/look/tokens.css';
import '../../src/look/components.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { ApiError, type Call, createCall } from '../../src/api/call.ts';
import { createQueries } from '../../src/api/queries.ts';
import { createAuth, type Session } from '../../src/auth/session.ts';
import * as database from '../../src/offline/database.ts';
import { keep } from '../../src/offline/waiting.ts';
import { Questions } from '../../src/parts/ask.tsx';
import { CurrentTab } from '../../src/parts/Frame.tsx';
import { Toasts } from '../../src/parts/toast.tsx';
import { WhoIsHere } from '../../src/person.tsx';
import { ServicesContext } from '../../src/services.tsx';
import { ANSWERS, me, pageOfListings, saleOf } from './examples.ts';
import { AllParts } from './all-parts.tsx';
import { CardPage, CardsPage, ListPage, OfferPage, SellPage } from './pages.tsx';
import { AskPage } from './people.tsx';
import { ItemsPage, LeavePage, PicturePage, RowsPage, WritePage } from './tries.tsx';

const PAGES = {
  parts: AllParts,
  cards: CardsPage,
  card: CardPage,
  sell: SellPage,
  offer: OfferPage,
  list: ListPage,
  items: ItemsPage,
  rows: RowsPage,
  write: WritePage,
  leave: LeavePage,
  picture: PicturePage,
  ask: AskPage,
};
const query = new URLSearchParams(location.search);
const name = (query.get('page') ?? 'parts') as keyof typeof PAGES; // typed by a developer

const session: Session = {
  accessToken: 'a',
  refreshToken: 'b',
  renewAt: Number.MAX_SAFE_INTEGER,
  endsAt: Number.MAX_SAFE_INTEGER,
  userId: me.id,
};
// A test can put a real person here, and an API behind this address.
const token = query.get('token');
localStorage.setItem('session', JSON.stringify({ ...session, accessToken: token ?? 'a' }));

const pretend = (async (route, input) => {
  if (route === 'GET /v1/listings') return pageOfListings(input);
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (route in ANSWERS) return ANSWERS[route];
  throw new ApiError(route, 404, { code: 'not_found' });
}) as Call;

const auth = createAuth({ url: '', key: '' });
const call = token === null ? pretend : createCall({ apiUrl: location.origin, token: auth.token });
const app = {
  appEnv: 'local' as const,
  release: 'local',
  formerHosts: [],
  appName: 'Dealt Cards',
  apiUrl: '',
  authUrl: '',
  authKey: '',
  storageOrigin: '',
  sentryDsn: undefined,
  supportEmail: 'help@example.com',
  terms: [],
  privacy: [],
  hasMailCodes: true,
  turnstileKey: undefined,
  stripeKey: undefined,
  hasMicrosoft: false,
};

function Book() {
  const [queries] = useState(createQueries);
  const Page = PAGES[name];
  return (
    <ServicesContext value={{ app, auth, call }}>
      <QueryClientProvider client={queries}>
        <WhoIsHere>
          <CurrentTab value="cards">
            <Page />
          </CurrentTab>
          <Questions />
          <Toasts />
        </WhoIsHere>
      </QueryClientProvider>
    </ServicesContext>
  );
}

// For what no button does: the database of the phone, and something that could not be sent.
const getStuck = () => Promise.all([1, 2, 3].map((index) => keep(saleOf(me.id, index, 'stuck'))));
Object.assign(globalThis, { database, getStuck });

const root = document.querySelector('#root');
if (root === null) throw new Error('No place for the page');
createRoot(root).render(
  <StrictMode>
    <Book />
  </StrictMode>,
);
