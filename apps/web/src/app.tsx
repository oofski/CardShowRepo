'use client';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { createCall } from './api/call.ts';
import { noteTime } from './api/clock.ts';
import { type Need, useNeed } from './api/needs.ts';
import { createQueries, loadChanged } from './api/queries.ts';
import { createAuth } from './auth/session.ts';
import { readSignIn, safePath, stepFor, takeWish } from './auth/steps.ts';
import { fill, type FirstPage } from './first-page.ts';
import { NEXT_AFTER_MS } from './later.ts';
import { tidy, watchPerson } from './leave.ts';
import { useCopy } from './offline/copy.ts';
import { useNewsOnPhone } from './offline/push.ts';
import { useSending } from './offline/sender.ts';
import { keepReader, loadAgain, Start } from './offline/start.tsx';
import { Questions } from './parts/ask.tsx';
import { Button } from './parts/Button.tsx';
import { Empty } from './parts/Empty.tsx';
import { CurrentTab, Frame, useNewsCount } from './parts/Frame.tsx';
import { Loading, TOO_LONG } from './parts/Loaded.tsx';
import { Refused } from './parts/Refused.tsx';
import { Toasts } from './parts/toast.tsx';
import {
  admit,
  useCollection,
  useSettings,
  useShop,
  useSide,
  useWho,
  WhoIsHere,
} from './person.tsx';
import { startReports } from './report.ts';
import {
  type Address,
  AddressContext,
  cameBack,
  replace,
  restorePosition,
  useAddressBar,
} from './router.tsx';
import { run } from './run.ts';
import { findScreen, type Screen, type ScreenEntry, SCREENS } from './screens.ts';
import type { AppSettings } from './server/settings.ts';
import { type Services, ServicesContext, useServices } from './services.tsx';
import { afterSignUp } from './side.ts';
import { hasUnsaved } from './unsaved.ts';

interface AppProps {
  settings: AppSettings;
  /** What the web server has drawn, until the app is ready. */
  first?: ReactNode;
  /** What it knew when it drew that. Missing where it has drawn only the frame. */
  page?: FirstPage | undefined;
}

/**
 * The whole app, on one page. The server does not know the person, and for most addresses it only draws an empty frame. A
 * public page has its text from the start, and stays until its screen is there.
 */
export function App({ settings, first, page }: AppProps) {
  const [services] = useState(() => createServices(settings));
  const [loadedAt] = useState(() => Date.now());
  const [isTidy, setTidy] = useState(false);
  const shown = useShown();
  const { auth } = services;
  const userId = useSyncExternalStore(
    auth.subscribe,
    () => auth.read()?.userId,
    () => undefined,
  );

  useEffect(() => {
    // The first screen has its answers at once, and compares them with the time.
    if (page !== undefined) noteTime(page.madeAt, performance.timeOrigin);
  }, [page]);
  useEffect(() => {
    startReports({ settings, screen: () => findScreen(location.pathname)?.screen.path ?? '' });
    // Nothing of the person before may be on the page, not even for a moment.
    run(async () => {
      await tidy(auth.read()?.userId);
      openLostSignIn(auth.read() !== undefined);
      setTidy(true);
    });
    return watchPerson(auth);
  }, [settings, auth]);

  const isLoading = shown?.address.path === page?.path && shown?.Content === undefined;
  if (shown === undefined || !isTidy || isLoading) {
    if (first === undefined) return <EmptyPage name={settings.appName} />;
    return (
      <>
        {first}
        <div className="note new-version late" data-nosnippet="">
          <LoadAgain className="button" />
        </div>
      </>
    );
  }
  return (
    <ServicesContext value={services}>
      {/* The web server has asked as a stranger. What somebody sees who is signed in is for the API to say. */}
      <Person key={userId ?? 'nobody'} loadedAt={loadedAt} page={userId ? undefined : page}>
        <Page {...shown} page={page} />
      </Person>
      <Questions />
      <Toasts />
      <Start canReload={nothingIsLost} />
    </ServicesContext>
  );
}

function createServices(app: AppSettings): Services {
  const auth = createAuth({ url: app.authUrl, key: app.authKey });
  return { app, auth, call: createCall({ apiUrl: app.apiUrl, token: auth.token }) };
}

/**
 * A browser never asks again for a script that got lost, and then nothing of the app runs. So this helps without any: the
 * style shows the words after a while, and the link is a real one to the same address.
 */
const LoadAgain = ({ className }: { className: string }) => (
  <>
    <p>{TOO_LONG}</p>
    {/* oxlint-disable-next-line jsx-a11y/anchor-is-valid */}
    <a className={className} href="">
      Load again
    </a>
  </>
);

function EmptyPage({ name }: { name: string }) {
  return (
    <div className="frame">
      <header className="top">
        <div className="top-row">
          <p className="title">{name}</p>
        </div>
      </header>
      <main className="empty late">
        <LoadAgain className="button main" />
      </main>
    </div>
  );
}

/** The phone has closed the app while somebody looked for the code in their mail. They go on where they were. */
function openLostSignIn(isSignedIn: boolean): void {
  const step = readSignIn();
  const isStart = location.pathname + location.search === '/cards';
  if (step?.to !== undefined && isStart && !isSignedIn) replace(stepFor('/sign-in', step.next));
}

/** Whether the page can load again by itself. A list that loads its next page is busy too, and loses nothing. */
const nothingIsLost = (): boolean =>
  !hasUnsaved() &&
  document.querySelector('dialog[open], video, [aria-busy="true"]:not(.more *)') === null &&
  [...document.querySelectorAll('textarea, input:not([type="search"])')].every(
    // Both have a value.
    (field) => (field as HTMLInputElement).value === '',
  );

interface Shown {
  address: Address;
  id: string;
  /** Missing for an address that we do not have. */
  screen: ScreenEntry | undefined;
  /** Missing as long as its file is on its way. */
  Content: Screen | undefined;
}

const loaded = new Map<string, Screen>();

async function load({ path, load: loadFile }: ScreenEntry): Promise<Screen> {
  try {
    const { default: screen } = await loadFile();
    loaded.set(path, screen);
    sessionStorage.removeItem(TRIED);
    return screen;
  } catch {
    // Its file has gone with an older version, or there is no connection.
    const signal = AbortSignal.timeout(4_000);
    const isThere = await fetch('/health', { cache: 'no-store', signal }).then(
      ({ ok }) => ok,
      () => false,
    );
    if (isThere && sessionStorage.getItem(TRIED) === null) {
      sessionStorage.setItem(TRIED, 'yes');
      location.reload();
    }
    return NotLoaded; // only now. The next tap tries again
  }
}
const TRIED = 'loaded-again-for-a-file';

function NotLoaded() {
  return (
    <Frame title="This page did not load." back="/cards">
      <Button kind="main" onTap={loadAgain}>
        Load again
      </Button>
    </Frame>
  );
}

/** For longer than this a tap must not look as if nothing had happened. */
const PATIENCE_MS = 1_000;

/**
 * The screen that is on the page. The one before stays until the next has arrived, or for a moment when that takes long.
 * This is not left to Suspense, because React then waits for 300 ms.
 */
function useShown(): Shown | undefined {
  const address = useAddressBar();
  const [shown, setShown] = useState<Shown>();
  const { screen, id = '' } = findScreen(address.path) ?? {};
  const present = screen && loaded.get(screen.path);
  const isHere = address.path !== '' && (screen === undefined || present !== undefined);
  if (isHere && (shown?.address !== address || shown.Content !== present)) {
    setShown({ address, id, screen, Content: present });
  }

  useEffect(() => {
    if (screen === undefined || isHere) return;
    let isOver = false;
    const show = (Content?: Screen) => {
      if (!isOver) setShown({ address, id, screen, Content });
    };
    const timer = setTimeout(show, PATIENCE_MS);
    run(async () => {
      const Content = await load(screen);
      clearTimeout(timer);
      show(Content);
    });
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [address, id, screen, isHere]);

  useEffect(() => {
    // The app once began at "/", and a phone can still have that step. The web server has another page there now.
    if (address.path !== '' && screen === undefined && cameBack()) location.reload();
  }, [address, screen]);

  const isReady =
    shown !== undefined && (shown.screen === undefined || shown.Content !== undefined);
  useEffect(() => {
    if (!isReady) return;
    const loadOthers = () => run(loadAll);
    const timer = setTimeout(loadOthers, NEXT_AFTER_MS);
    addEventListener('online', loadOthers);
    return () => {
      clearTimeout(timer);
      removeEventListener('online', loadOthers);
    };
  }, [isReady]);
  return shown;
}

/**
 * So that each screen opens at once, and without a connection when there is no service worker. Not those for admins: hardly
 * anybody ever opens one.
 */
async function loadAll(): Promise<void> {
  for (const { path, who, load: loadFile } of SCREENS) {
    if (loaded.has(path) || who === 'admin') continue;
    const file = await loadFile().catch(() => undefined);
    if (file === undefined) return; // no connection. It goes on when there is one
    loaded.set(path, file.default);
  }
}

interface PersonProps {
  page: FirstPage | undefined;
  loadedAt: number;
  children: ReactNode;
}
/** Everything that is known about one person. With somebody else it begins anew. */
function Person({ page, loadedAt, children }: PersonProps) {
  const [queries] = useState(() => {
    const made = createQueries();
    if (page !== undefined) fill(made, page, loadedAt);
    return made;
  });
  return (
    <QueryClientProvider client={queries}>
      <WhoIsHere>
        {children}
        <Needs />
        <InBackground />
      </WhoIsHere>
    </QueryClientProvider>
  );
}

function Page({ address, id, screen, Content, page }: Shown & { page: FirstPage | undefined }) {
  const { path, query } = address;
  const { app } = useServices();
  const who = useWho();
  const side = useSide();
  const hasShop = useShop() !== undefined;
  const admission = screen === undefined ? 'not_here' : admit(screen.who, who);
  const search = query.toString(); // `size` came to iPhones only with 17.0
  const here = search === '' ? path : `${path}?${search}`;
  const next = safePath(query.get('next'));
  const elsewhere = {
    in: undefined,
    wait: undefined,
    unknown: undefined,
    not_here: undefined,
    sign_in: stepFor('/sign-in', here),
    welcome: stepFor('/welcome', path === '/sign-in' ? next : here),
    next: path === '/welcome' ? afterSignUp(next, side, hasShop) : next,
    notices: '/account/notices',
    sell: '/sell',
  }[admission];
  useEffect(() => {
    // They may be on their way to another page already.
    if (elsewhere !== undefined && location.pathname === path) replace(elsewhere);
  }, [elsewhere, path]);

  const title = admission === 'not_here' ? 'This is not here.' : (screen?.title ?? '');
  // A search engine reads the title when the app is there, and it would be the same for every card.
  useTitle(page?.path === path ? page.title : `${title} · ${app.appName}`);
  const isIn = admission === 'in' && elsewhere === undefined;
  useArrival(path, here);

  let content: ReactNode;
  if (admission === 'not_here') {
    content = (
      <Frame title={title} back="/cards">
        <Empty text="The address is wrong, or it is only for others.">
          <Button href="/cards">All cards</Button>
        </Empty>
      </Frame>
    );
  } else if (!isIn) {
    content = (
      <Frame title={title} back="/cards">
        {who.state === 'unknown' ? (
          <Refused by={who.asked} />
        ) : (
          <Loading {...(who.state === 'loading' && { onAgain: who.reload })} />
        )}
      </Frame>
    );
  } else if (Content === undefined) {
    content = (
      <Frame title={title} back="/cards">
        <Loading onAgain={loadAgain} />
      </Frame>
    );
  } else {
    content = <Content key={path} id={id} />;
  }
  return (
    <AddressContext value={address}>
      <CurrentTab value={screen?.tab}>{content}</CurrentTab>
    </AddressContext>
  );
}

function useTitle(title: string): void {
  useEffect(() => {
    const write = () => {
      if (document.title !== title) document.title = title;
    };
    write();
    // Next can be ready later than we are, and then writes the title of the web server once more.
    const observer = new MutationObserver(write);
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [title]);
}

/** The page that somebody was on before. Not a part of the page, because all of that begins anew with another person. */
let lastPath: string | undefined;

/** What a browser does when it opens a page: the place on the page, and where a screen reader begins. */
function useArrival(path: string, here: string): void {
  useLayoutEffect(() => {
    const isFirst = lastPath === undefined;
    const isNewPage = lastPath !== path;
    lastPath = path;
    if (isFirst) return;
    restorePosition(isNewPage);
    if (isNewPage) document.querySelector('h1')?.focus({ preventScroll: true });
  }, [path, here]);
}

/** What the API can want from a person before it goes on. Hardly anybody needs one at the start, so they come later. */
const SHEETS = {
  code: async () => (await import('./screens/people/CodeSheet.tsx')).CodeSheet,
  confirm: async () => (await import('./screens/people/ConfirmSheet.tsx')).ConfirmSheet,
};
type NeedSheet = Awaited<ReturnType<(typeof SHEETS)[Need]>>;

function Needs() {
  const open = useNeed();
  const [sheets, setSheets] = useState<{ [K in Need]?: NeedSheet }>({});
  useEffect(() => {
    if (open === undefined) return;
    const { need, end } = open;
    SHEETS[need]().then(
      (sheet) => setSheets((known) => ({ ...known, [need]: sheet })),
      () => end(false), // no connection. The button says what the API has said
    );
  }, [open]);
  const Content = open && sheets[open.need];
  return Content && <Asked Content={Content} onEnd={open.end} />;
}

function Asked({ Content, onEnd }: { Content: NeedSheet; onEnd: (isDone: boolean) => void }) {
  return <Content isOpen onClose={() => onEnd(false)} onDone={() => onEnd(true)} />;
}

/** What can be different when there is news. */
const NEWS_ABOUT = [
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

/** What goes on whatever screen is open. */
function InBackground() {
  const { call } = useServices();
  const queries = useQueryClient();
  const isIn = useWho().state === 'account';
  const [hasShop, hasCollection] = [useShop() !== undefined, useCollection() !== undefined];
  const unread = useNewsCount()?.unread;
  const known = useRef(unread);
  useSettings(); // so that the first screen that needs them has them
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
