'use client';
import { QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';

import { createCall } from './api/call.ts';
import { noteTime } from './api/clock.ts';
import { type Need, useNeed } from './api/needs.ts';
import { createQueries } from './api/queries.ts';
import { createAuth, signedInId } from './auth/session.ts';
import { readSignIn, safePath, stepFor } from './auth/steps.ts';
import { fill, type FirstPage } from './first-page.ts';
import { later, loadLater, NEXT_AFTER_MS } from './later.ts';
import { isInstalled } from './offline/install.ts'; // it hears the browser from the first page on
import { loadAgain, Start } from './offline/start.tsx';
import { readUnsent, sendNow } from './offline/waiting.ts';
import { ask, Questions } from './parts/ask.tsx';
import { Button } from './parts/Button.tsx';
import { Empty } from './parts/Empty.tsx';
import { CurrentTab, Frame, IsAsDrawn } from './parts/Frame.tsx';
import { Loading, TOO_LONG } from './parts/Loaded.tsx';
import { Refused } from './parts/Refused.tsx';
import { Toasts } from './parts/toast.tsx';
import { admit, useSettings, useShop, useSide, useWho, WhoIsHere } from './person.tsx';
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
import { afterSignUp, startOf } from './side.ts';
import { tidy, watchPerson } from './tidy.ts';
import { hasUnsaved } from './unsaved.ts';
import './often.ts';
import { setLeave, stopTesting, type Testing, testing, write } from './world.ts';

interface AppProps {
  settings: AppSettings;
  /** What the web server has drawn, until the app is ready. */
  first?: ReactNode;
  /** What it knew when it drew that. Missing where it has drawn only the frame. */
  page?: FirstPage | undefined;
}

/** A page never changes its world, see world.ts. */
const never = () => () => {};

/**
 * The whole app, on one page. The server does not know the person, and for most addresses it only draws an empty frame. A
 * public page has its text from the start, and stays until its screen is there.
 */
export function App({ settings, ...drawn }: AppProps) {
  const now = useSyncExternalStore(never, testing, () => undefined);
  return (
    <>
      {now && <TestBar now={now} />}
      {/* What the web server has drawn is of the real world. */}
      <World settings={settings} {...(now === undefined && drawn)} />
    </>
  );
}

/** Only a tester needs it. Nothing of the test world shows before it is here, so nobody ever sees that without the bar. */
const loadBar = () => import('./parts/Testing.tsx');
const useBar = later(loadBar);
const FOR_BAR = {
  ask,
  hasUnsaved,
  Button,
  setLeave,
  stopTesting,
  write,
  readUnsent: () => readUnsent(signedInId() ?? ''),
  sendNow,
};
function TestBar({ now }: { now: Testing }) {
  const part = useBar();
  return part && <part.TestBar now={now} app={FOR_BAR} />;
}

function World({ settings, first, page }: AppProps) {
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
      if (!(await tidy(auth.read()?.userId))) return; // another page comes
      if (testing() !== undefined) await loadLater(loadBar);
      openLostSignIn(auth.read() !== undefined);
      setTidy(true);
    });
    return watchPerson(auth, (go) => {
      if (!hasUnsaved()) return go();
      run(async () => (await (await loadLater(loadBar)).mayFollow(FOR_BAR)) && go());
    });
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
  // What is typed beside the cards stands in the address.
  [...document.querySelectorAll('textarea, input:not([type="search"], .filter-side *)')].every(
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

const FOR_TEAM = /^.(admin|portal)/;
/**
 * So that each screen opens at once, and without a connection when there is no service worker. Not those for admins and the
 * door of our team: hardly anybody ever opens one.
 */
async function loadAll(): Promise<void> {
  for (const { path, load: loadFile } of SCREENS) {
    if (loaded.has(path) || FOR_TEAM.test(path)) continue;
    const file = await loadFile().catch(() => undefined);
    if (file === undefined) return; // no connection. It goes on when there is one
    loaded.set(path, file.default);
  }
}

const NOT_FOR_THEM = 'The address is wrong, or it is only for others.';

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
  // An icon can lead to All cards, from before there was a Home. It counts until somebody goes on from there.
  const [begun, setBegun] = useState(() => (isInstalled() ? path : undefined));
  if (begun !== undefined && begun !== path) setBegun(undefined);
  const [isAsDrawn, setAsDrawn] = useState(true);
  if (isAsDrawn && path !== page?.path) setAsDrawn(false);
  // A test person has no way in there, and whoever they are has one.
  const isForTeam = testing() !== undefined && FOR_TEAM.test(path);
  const admission = isForTeam || screen === undefined ? 'not_here' : admit(screen.who, who);
  const search = query.toString(); // `size` came to iPhones only with 17.0
  const here = search === '' ? path : `${path}?${search}`;
  const next = safePath(query.get('next'));
  const start = begun === here ? startOf(here, side, hasShop) : here;
  const elsewhere = {
    in: start === here ? undefined : start,
    wait: undefined,
    unknown: undefined,
    not_here: undefined,
    sign_in: stepFor('/sign-in', here),
    welcome: stepFor('/welcome', path === '/sign-in' ? next : here),
    next: (path === '/welcome' ? afterSignUp : startOf)(next, side, hasShop),
    notices: '/account/notices',
    sell: '/sell',
  }[admission];
  useEffect(() => {
    // They may be on their way to another page already.
    if (elsewhere !== undefined && location.pathname === path) replace(elsewhere);
  }, [elsewhere, path]);

  const missing = isForTeam ? 'You are testing.' : 'This is not here.';
  const title = admission === 'not_here' ? missing : (screen?.title ?? '');
  // A search engine reads the title when the app is there, and it would be the same for every card.
  useTitle(page?.path === path ? page.title : `${title} · ${app.appName}`);
  const isIn = admission === 'in' && elsewhere === undefined;
  useArrival(path, here);

  let content: ReactNode;
  if (admission === 'not_here') {
    content = (
      <Frame title={title} back="/cards">
        {isForTeam ? (
          <div className="empty">
            <Button kind="main" onTap={() => stopTesting()}>
              Stop testing and open the dashboard
            </Button>
          </div>
        ) : (
          <Empty text={query.has('testing') ? 'Testing has ended.' : NOT_FOR_THEM}>
            <Button kind="second" href="/cards">
              All cards
            </Button>
          </Empty>
        )}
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
      <IsAsDrawn value={isAsDrawn}>
        <CurrentTab value={screen?.tab}>{content}</CurrentTab>
      </IsAsDrawn>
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

/** Whoever is signed in needs it at once: it sends what waits, and keeps the cards of a seller on the phone. */
const useBackground = later(() => import('./background.tsx'));

function InBackground() {
  useSettings(); // so that the first screen that needs them has them
  const part = useBackground(useWho().state !== 'nobody');
  return part && <part.Background />;
}
