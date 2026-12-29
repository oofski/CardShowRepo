'use client';
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useAnswer } from '../api/use-answer.ts';
import { stepFor } from '../auth/steps.ts';
import { needsYou } from '../offline/entries.ts';
import { useOthersWait, useReading, useWaiting } from '../offline/waiting.ts';
import { useCollection, useMe, useShop, useWho } from '../person.tsx';
import { back as goBack, Link } from '../router.tsx';
import type { Tab } from '../screens.ts';
import { useServices } from '../services.tsx';
import { VERSION } from '../version.ts';
import { IconButton, useIsOffline } from './Button.tsx';
import { Icon, type IconName } from './icons.tsx';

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
  /** In place of the title, such as a search field. */
  top?: ReactNode;
  /** A second line at the top, such as filters. */
  under?: ReactNode;
  /** The main button of the page, in place of the tabs. */
  bar?: ReactNode;
  children: ReactNode;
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
  top,
  under,
  bar,
  children,
}: FrameProps) {
  const isHidden = isTitleHidden || top !== undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // It has gone: the title of the page that was still empty, or the button that has done its work.
    const isLost = document.activeElement === document.body && focused?.isConnected === false;
    // At the end of a list the browser knows the place, and the title is far away from it.
    if (isLost && focused?.closest('.more') === null)
      heading.current?.focus({ preventScroll: true });
  });
  return (
    <div
      className={bar ? 'frame has-bar' : 'frame'}
      onFocus={({ target }) => {
        focused = target;
      }}
    >
      <Tabs />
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
            {icons ?? (back === undefined && <PersonIcons />)}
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
    </div>
  );
}

/** The tab that the present screen belongs to, from screens.ts. */
export const CurrentTab = createContext<Tab | undefined>(undefined);

const TABS: { tab: Tab; label: string; icon: IconName; href: string }[] = [
  { tab: 'cards', label: 'Cards', icon: 'grid', href: '/cards' },
  { tab: 'booths', label: 'Booths', icon: 'booth', href: '/shows' },
  { tab: 'sell', label: 'Sell', icon: 'scan', href: '/sell' },
  { tab: 'inventory', label: 'Inventory', icon: 'box', href: '/inventory' },
  { tab: 'watching', label: 'Watching', icon: 'heart', href: '/watching' },
  { tab: 'deals', label: 'Deals', icon: 'deals', href: '/deals' },
  // These two only on a computer (.only-wide), because the bar of a phone has room for five. The last one is for admins.
  { tab: 'collection', label: 'My collection', icon: 'collection', href: '/collection' },
  { tab: 'dashboard', label: 'Dashboard', icon: 'chart', href: '/admin' },
];

const ONLY_WIDE: { [T in Tab]?: string } = {
  collection: 'only-wide',
  dashboard: 'only-wide apart',
};

/** As in components.css. */
const WIDE = '(min-width: 900px)';
function watchWidth(listener: () => void): () => void {
  const query = matchMedia(WIDE);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
const useIsWide = (): boolean =>
  useSyncExternalStore(
    watchWidth,
    () => matchMedia(WIDE).matches,
    () => false,
  );

function Tabs() {
  const tab = use(CurrentTab);
  const isWide = useIsWide();
  // On a phone the own collection is a part of the page Watching.
  const current = tab === 'collection' && !isWide ? 'watching' : tab;
  const hasShop = useShop() !== undefined;
  const isAdmin = useMe()?.isAdmin === true;
  const waiting = useDealsCount();
  const isLocked = useWho().state === 'suspended';
  const { app } = useServices();
  const others: Tab[] = [
    hasShop ? 'watching' : 'inventory',
    ...(isAdmin ? [] : (['dashboard'] as const)),
  ];
  const tabs = TABS.filter(({ tab }) => !others.includes(tab));
  if (isLocked) return null; // each of them would lead back to the one page that they have
  return (
    <nav className="tabs" aria-label="Main">
      <a className="brand-app" href="/">
        {app.appName}
      </a>
      <ul>
        {tabs.map(({ tab, label, icon, href }) => (
          <li key={tab} className={ONLY_WIDE[tab]}>
            <Link href={href} aria-current={tab === current ? 'page' : undefined}>
              <Icon name={icon} />
              {label}
              {tab === 'deals' && waiting > 0 && (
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
  return useAnswer('GET /v1/notifications/count', isIn ? {} : 'skip', { every: NEWS_EVERY_MS })
    .data;
}

/** The bell and the person, for the top of a page. */
export function PersonIcons() {
  const news = useNewsCount();
  const isIn = useMe() !== undefined;
  if (!isIn) return <IconButton icon="person" label="Sign in, or your account" href="/account" />;
  const count = news?.unread ? `${news.unread}${news.isMore ? '+' : ''}` : undefined;
  return (
    <>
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
