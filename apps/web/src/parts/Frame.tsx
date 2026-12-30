'use client';
import {
  createContext,
  type ReactNode,
  type SubmitEvent,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useAnswer } from '../api/use-answer.ts';
import { stepFor } from '../auth/steps.ts';
import { Brand } from '../look/Brand.tsx';
import { needsYou } from '../offline/entries.ts';
import { useOthersWait, useReading, useWaiting } from '../offline/waiting.ts';
import { useCollection, useMe, useShop, useSide, useWho } from '../person.tsx';
import { back as goBack, go, Link, useAddress } from '../router.tsx';
import type { Tab } from '../screens.ts';
import { useServices } from '../services.tsx';
import { menuOf } from '../side.ts';
import { VERSION } from '../version.ts';
import { testing } from '../world.ts';
import { IconButton, useIsOffline } from './Button.tsx';
import { FindCards } from './FindCards.tsx';
import { Icon } from './icons.tsx';
import { SideChip, SideSheet, SideSheetOpener } from './Side.tsx';

interface FrameProps {
  /** The heading of the page. A screen reader begins here. */
  title: string;
  /** Only a screen reader gets the title, because the page shows it in another place. */
  isTitleHidden?: boolean;
  /** Shows an arrow: to the page before, or to this address when somebody came in from outside. */
  back?: string;
  /** Shows an X in place of the arrow, for something that somebody does step by step. */
  isFlow?: boolean;
  /** Two at most. Without them, a page that has no arrow has the bell and the person. */
  icons?: ReactNode;
  /** Whether a computer has the search for cards above it. Not where a camera fills the page, or the page is that search. */
  hasSearch?: boolean;
  /** In place of the title, such as a search field. Below the search for cards it stands beside the title. */
  top?: ReactNode;
  /** A second line at the top, such as filters. */
  under?: ReactNode;
  /** The main button of the page, in place of the tabs. */
  bar?: ReactNode;
  children: ReactNode;
}

const readSearch = () => document.querySelector<HTMLInputElement>('#find-cards');

function findCards(event: SubmitEvent<HTMLFormElement>): void {
  event.preventDefault();
  const q = readSearch()?.value.trim() ?? '';
  go(`/cards${q && `?${new URLSearchParams({ q })}`}`);
}

/** The page that had a frame last. */
let lastPath: string | undefined;

/**
 * A page can have another frame when its answers are there, and so it is when the app takes over from the web server. The
 * one from before is still on the page while the next is made, so the search in the next goes on with the same words.
 */
function begunOn(path: string) {
  const field = readSearch();
  if (field === null || (lastPath ?? path) !== path) return undefined;
  return { defaultValue: field.value, autoFocus: field === document.activeElement };
}

/** What had the focus last, on this page or on the one before. */
let focused: Element | undefined;

/** What every page has around it. */
export function Frame({
  title,
  isTitleHidden = false,
  back,
  isFlow = false,
  icons,
  hasSearch = !isFlow,
  top,
  under,
  bar,
  children,
}: FrameProps) {
  const isWide = useIsWide();
  const isLocked = useWho().state === 'suspended'; // each entry would lead back to the one page that they have
  const isBelowSearch = hasSearch && isWide && !isLocked;
  const isHidden = isTitleHidden || (top !== undefined && !isBelowSearch);
  const [isSideOpen, setSideOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { path } = useAddress();
  useLayoutEffect(() => {
    lastPath = path;
    // It has gone: the title of the page that was still empty, or the button that has done its work.
    const isLost = document.activeElement === document.body && focused?.isConnected === false;
    // At the end of a list the browser knows the place, and the title is far away from it.
    if (isLost && focused?.closest('.more') === null)
      heading.current?.focus({ preventScroll: true });
  });
  return (
    <SideSheetOpener value={setSideOpen}>
      <div
        className={bar ? 'frame has-bar' : 'frame'}
        onFocus={({ target }) => {
          focused = target;
        }}
      >
        {!isLocked && <Tabs />}
        {isBelowSearch && (
          <FindCards onSubmit={findCards} begun={begunOn(path)}>
            <PersonIcons />
          </FindCards>
        )}
        <header className="top">
          <div className="top-row">
            {back !== undefined && (
              <IconButton
                icon={isFlow ? 'close' : 'back'}
                label={isFlow ? 'Close' : 'Back'}
                onTap={() => goBack(back)}
              />
            )}
            <h1 ref={heading} className={isHidden ? 'sr' : 'title'} tabIndex={-1}>
              {title}
            </h1>
            {top ?? (isTitleHidden && <span className="title" />)}
            <div className="top-end">
              <Unsent />
              {icons ?? (back === undefined && !isBelowSearch && <PersonIcons />)}
            </div>
          </div>
          {under}
        </header>
        <NoConnection />
        <SignInToSend />
        <main>{children}</main>
        {bar && (
          <div className="bar">
            <div className="bar-inside">{bar}</div>
          </div>
        )}
        <SideSheet isOpen={isSideOpen} onClose={() => setSideOpen(false)} />
      </div>
    </SideSheetOpener>
  );
}

/** The tab that the present screen belongs to, from screens.ts. */
export const CurrentTab = createContext<Tab | undefined>(undefined);

/** Whether the window is at least so wide, as a hook. The styles have the same width. */
export function fromWidth(pixels: number): () => boolean {
  const query = `(min-width: ${pixels}px)`;
  const watch = (listener: () => void) => {
    const width = matchMedia(query);
    width.addEventListener('change', listener);
    return () => width.removeEventListener('change', listener);
  };
  return function useIsWide() {
    return useSyncExternalStore(
      watch,
      () => matchMedia(query).matches,
      () => false,
    );
  };
}
const useIsWide = fromWidth(900);

function Tabs() {
  const tab = use(CurrentTab);
  const isWide = useIsWide();
  const hasShop = useShop() !== undefined;
  const isAdmin = useMe()?.isAdmin === true;
  const tabs = menuOf(useSide(), { hasShop, isAdmin });
  // Where the bar of a phone has no place for it, the own collection is a part of the page Watching.
  const isAway = !isWide && tabs.some((one) => one.tab === tab && one.only !== undefined);
  const current = tab === 'collection' && isAway ? 'watching' : tab;
  const waiting = useDealsCount();
  const { app } = useServices();
  return (
    <nav className="tabs" aria-label="Main">
      <div className="brand-line">
        {/* The website is always the real one. */}
        <a className="brand-app" href={testing() ? '/cards' : '/'}>
          <Brand appName={app.appName} />
        </a>
        <SideChip />
      </div>
      <ul>
        {tabs.map(({ tab: one, label, icon, href, only }) => (
          <li key={one} className={only}>
            <Link href={href} aria-current={one === current ? 'page' : undefined}>
              <Icon name={icon} />
              {label}
              {one === 'deals' && waiting > 0 && (
                <>
                  <span className="count" aria-hidden="true">
                    {waiting > 99 ? '99+' : waiting}
                  </span>
                  <span className="sr">, {waiting} for you</span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
      <a className="version-app" href="/whats-new">
        Version {VERSION}
      </a>
    </nav>
  );
}

/** How many offers, sales and purchases wait for this person. */
function useDealsCount(): number {
  const isIn = useMe() !== undefined;
  const { data } = useAnswer(
    'GET /v1/deals',
    isIn ? { query: { tab: 'pending', limit: 1 } } : 'skip',
  );
  return data === undefined ? 0 : data.waiting + data.waitingSales + data.paymentProblems;
}

/** Nothing else tells somebody about an offer that is over in half an hour. */
const NEWS_EVERY_MS = 30_000;
export function useNewsCount(): { unread: number; isMore: boolean } | undefined {
  const isIn = useMe() !== undefined;
  const looks = { every: NEWS_EVERY_MS, goesOn: true };
  return useAnswer('GET /v1/notifications/count', isIn ? {} : 'skip', looks).data;
}

/** On which side somebody is, the bell and the person, for the top of a page. On a computer the menu has the side. */
export function PersonIcons() {
  const news = useNewsCount();
  const isIn = useMe() !== undefined;
  if (!isIn) return <IconButton icon="person" label="Sign in, or your account" href="/account" />;
  const count = news?.unread ? `${news.unread}${news.isMore ? '+' : ''}` : undefined;
  return (
    <>
      <SideChip />
      <IconButton
        icon="bell"
        label={count === undefined ? 'News' : `News, ${count} new`}
        href="/news"
        count={count}
      />
      <IconButton icon="person" label="Your account" href="/account" />
    </>
  );
}

/** What goes out within this time needs no word. Otherwise each card that somebody scans would flash one. */
const SOON_MS = 3_000;
/** Whether something has waited for longer than that. `since`: the moment from which the oldest one waits. */
function useIsLate(since: number): boolean {
  const lateAt = since + SOON_MS;
  const [passed, setPassed] = useState(() => Date.now());
  useEffect(() => {
    if (lateAt === Infinity) return; // nothing waits
    // Never longer than that, also when somebody has set the clock of the phone back.
    const rest = Math.min(Math.max(lateAt - Date.now(), 0), SOON_MS);
    const timer = setTimeout(() => setPassed(Math.max(lateAt, Date.now())), rest);
    return () => clearTimeout(timer);
  }, [lateAt]);
  return passed >= lateAt;
}

/** What this phone has not sent yet, and what somebody has to know about something that it has sent. */
function Unsent() {
  const all = useWaiting();
  const isOffline = useIsOffline();
  const reading = useReading();
  const hasShop = useShop() !== undefined;
  const needy = all.filter(needsYou).length;
  const unsent = all.filter(({ state }) => state !== 'done');
  const isLate = useIsLate(Math.min(...unsent.map(({ madeAt }) => Date.parse(madeAt))));
  // The phone does not give us what waits, and the page behind this says what to do.
  const isBroken = reading === 'broken' && hasShop;
  const isSaid = needy > 0 || isBroken || (unsent.length > 0 && (isLate || isOffline));
  if (!isSaid) return null;
  const need = isBroken ? 'Needs you' : `${needy} ${needy === 1 ? 'needs' : 'need'} you`;
  const isBad = isBroken || needy > 0;
  return (
    <Link className={`badge unsent${isBad ? ' bad' : ''}`} href="/waiting">
      {isBad ? need : `${unsent.length} waiting`}
    </Link>
  );
}

/** Their sign-in has ended, or they have signed out and left it here. It says nothing about who it was. */
function SignInToSend() {
  const isWaiting = useOthersWait();
  if (useWho().state !== 'nobody' || !isWaiting) return null;
  return (
    <p className="no-connection" role="status">
      Something waits on this phone.{' '}
      <Link href={stepFor('/sign-in', '/waiting')}>Sign in again to send it.</Link>
    </p>
  );
}

function NoConnection() {
  const isOffline = useIsOffline();
  const hasShop = useShop() !== undefined;
  const hasCollection = useCollection() !== undefined;
  if (!isOffline) return null;
  return (
    <p className="no-connection" role="status">
      No connection.{' '}
      {hasShop
        ? 'You can scan, add and sell. The rest needs a connection.'
        : hasCollection && 'You can add cards to your collection. The rest needs a connection.'}
    </p>
  );
}
