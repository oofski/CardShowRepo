'use client';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type SubmitEvent,
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import { useAnswer } from '../api/use-answer.ts';
import { stepFor } from '../auth/steps.ts';
import { later } from '../later.ts';
import { Brand } from '../look/Brand.tsx';
import { needsYou } from '../offline/entries.ts';
import { useOthersWait, useReading, useWaiting } from '../offline/waiting.ts';
import { useCollection, useMe, useShop, useSide, useWho } from '../person.tsx';
import { back as goBack, go, Link, useAddress } from '../router.tsx';
import type { Tab } from '../screens.ts';
import { useServices } from '../services.tsx';
import { menuOf, type Side } from '../side.ts';
import { VERSION } from '../version.ts';
import { testing } from '../world.ts';
import { IconButton, useIsOffline } from './Button.tsx';
import { FindCards, LookUpWords, SIGN_IN } from './FindCards.tsx';
import { Icon } from './icons.tsx';
import { SideChip, SideSheet, SideSheetOpener } from './Side.tsx';

interface FrameProps {
  /** The heading of the page. A screen reader begins here. */
  title: string;
  /** Only a screen reader gets the title, because the page shows it in another place. */
  isTitleHidden?: boolean;
  /** The page has its <h1> itself, below this. Then a computer has no line above the page. */
  hasOwnTitle?: boolean;
  /** Shows an arrow: to the page before, or to this address when somebody came in from outside. */
  back?: string;
  /** Shows an X in place of the arrow, for something that somebody does step by step. */
  isFlow?: boolean;
  /** Two at most. Without them, a page that has no arrow has the bell and the person. */
  icons?: ReactNode;
  /** Whether a computer has the search for cards above it. Not where a camera fills the page, or the page is that search. */
  hasSearch?: boolean;
  /** What that search finds here in place of every card, what stands in it, and what happens with the key Enter. */
  find?: ComponentProps<typeof FindCards>['about'] & {
    text: string;
    onEnter: (text: string) => void;
  };
  /** In place of the title, such as a search field. Below the search for cards it stands beside the title. */
  top?: ReactNode;
  /** A second line at the top, such as filters. */
  under?: ReactNode;
  /** The main button of the page, in place of the tabs. */
  bar?: ReactNode;
  children: ReactNode;
}

export const readSearch = () => document.querySelector<HTMLInputElement>('#find-cards');

const findCards = (q: string) => go(`/cards${q && `?${new URLSearchParams({ q })}`}`);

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
/**
 * It has gone: the title of the page that was still empty, or the button that has done its work. Then the title gets the
 * focus. A page with parts that come one after the other looks for it itself.
 */
export function findFocus(): void {
  const isLost = document.activeElement === document.body && focused?.isConnected === false;
  // At the end of a list the browser knows the place, and the title is far away from it.
  if (isLost && focused?.closest('.more') === null)
    document.querySelector('h1')?.focus({ preventScroll: true });
}

/** What every page has around it. */
export function Frame({
  title,
  isTitleHidden = false,
  hasOwnTitle = false,
  back,
  isFlow = false,
  icons,
  hasSearch = !isFlow,
  find,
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
  const { path } = useAddress();
  useLayoutEffect(() => {
    lastPath = path;
    findFocus();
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
          <FindCards
            onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
              event.preventDefault();
              (find?.onEnter ?? findCards)(readSearch()?.value.trim() ?? '');
            }}
            about={find}
            begun={begunOn(path) ?? { defaultValue: find?.text }}
            lookUp={<LookUp />}
          >
            <PersonIcons />
          </FindCards>
        )}
        <header className={hasOwnTitle ? 'top bare' : 'top'}>
          <div className="top-row">
            {back !== undefined && (
              <IconButton
                icon={isFlow ? 'close' : 'back'}
                label={isFlow ? 'Close' : 'Back'}
                onTap={() => goBack(back)}
              />
            )}
            {!hasOwnTitle && (
              <h1 className={isHidden ? 'sr' : 'title'} tabIndex={-1}>
                {title}
              </h1>
            )}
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
/** Whether this is still the page that the web server has drawn. Then nothing comes into the menu, and nobody asks for it. */
export const IsAsDrawn = createContext(false);

/** Whether the window is at least so wide, as a hook: in pixels, or as '80rem'. The styles have the same width. */
export function fromWidth(width: number | string): () => boolean {
  const query = `(min-width: ${typeof width === 'number' ? `${width}px` : width})`;
  const watch = (listener: () => void) => {
    const media = matchMedia(query);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  };
  return function useIsWide() {
    return useSyncExternalStore(
      watch,
      () => matchMedia(query).matches,
      () => false,
    );
  };
}
export const useIsWide = fromWidth(900);

/** The way to look up a slab, inside the search for cards. The web server draws the same as a plain link. */
export const LookUp = () => (
  <Link className="look-up" href="/look-up">
    <LookUpWords />
  </Link>
);

/** Only for whoever buys or looks around. A page does without it at first. */
const useShowFoot = later(() => import('../screens/home/ShowNow.tsx'));

function Tabs() {
  const tab = use(CurrentTab);
  const isWide = useIsWide();
  const hasShop = useShop() !== undefined;
  const isAdmin = useMe()?.isAdmin === true;
  const side = useSide();
  const tabs = menuOf(side, { hasShop, isAdmin });
  // Where the bar of a phone has no place for them, the own collection is a part of the page Watching, and the deals of Home.
  const isAway = !isWide && tabs.some((one) => one.tab === tab && one.only !== undefined);
  const current = (isAway && tab && PART_OF[tab]) || tab;
  const waiting = useWaitingCount(side);
  const { app } = useServices();
  const isStranger = useWho().state === 'nobody';
  const isAsDrawn = use(IsAsDrawn);
  // The page of a show has asked for it itself, so there a phone can say it from the beginning.
  const hasShow = side === 'buyer' || (isStranger && (!isAsDrawn || (!isWide && tab === 'booths')));
  const foot = useShowFoot(hasShow);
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
              {one === 'booths' && hasShow && !isWide && foot && <foot.ShowDot />}
              {one === (side === 'buyer' ? 'home' : 'deals') && waiting > 0 && (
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
      {hasShow && isWide && foot && <foot.ShowInMenu />}
      <a className="version-app" href="/whats-new">
        Version {VERSION}
      </a>
    </nav>
  );
}

const PART_OF: Partial<Record<Tab, Tab>> = { collection: 'watching', deals: 'home' };

/** How much waits for this person: for whoever buys what stands on Home, and for whoever sells what stands at Deals. */
function useWaitingCount(side: Side | undefined): number {
  const home = useAnswer('GET /v1/me/waiting', side === 'buyer' ? {} : 'skip').data;
  const deals = useAnswer(
    'GET /v1/deals',
    side === 'seller' ? { query: { tab: 'pending', limit: 1 } } : 'skip',
  ).data;
  if (side === 'buyer') return home?.count ?? 0;
  return deals === undefined ? 0 : deals.waiting + deals.waitingSales + deals.paymentProblems;
}

/** Nothing else tells somebody about an offer that is over in half an hour. */
const NEWS_EVERY_MS = 30_000;
export function useNewsCount(): { unread: number; isMore: boolean } | undefined {
  const isIn = useMe() !== undefined;
  const looks = { every: NEWS_EVERY_MS, goesOn: true };
  return useAnswer('GET /v1/notifications/count', isIn ? {} : 'skip', looks).data;
}

/**
 * On which side somebody is, the bell and the person, for the top of a page. On a computer the menu has the side.
 * `hasSide`: false where the page has the chip in another place.
 */
export function PersonIcons({ hasSide = true }: { hasSide?: boolean }) {
  const news = useNewsCount();
  const isIn = useMe() !== undefined;
  const isStranger = useWho().state === 'nobody';
  if (isStranger) {
    return (
      <Link className="sign-in" href="/account" aria-label={SIGN_IN}>
        Sign in
      </Link>
    );
  }
  if (!isIn) return <IconButton icon="person" label={SIGN_IN} href="/account" />;
  const count = news?.unread ? `${news.unread}${news.isMore ? '+' : ''}` : undefined;
  return (
    <>
      {hasSide && <SideChip />}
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
