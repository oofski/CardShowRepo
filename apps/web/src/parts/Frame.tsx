'use client';
import { createContext, type ReactNode, use } from 'react';

import { useAnswer } from '../api/use-answer.ts';
import { useWaiting } from '../offline/waiting.ts';
import { useMe, useShop, useWho } from '../person.tsx';
import { back as goBack, Link } from '../router.tsx';
import type { Tab } from '../screens.ts';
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
  return (
    <div className={bar ? 'frame has-bar' : 'frame'}>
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
          <h1 className={isHidden ? 'sr' : 'title'} tabIndex={-1}>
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
];

function Tabs() {
  const current = use(CurrentTab);
  const hasShop = useShop() !== undefined;
  const waiting = useDealsCount();
  const isLocked = useWho().state === 'suspended';
  const tabs = TABS.filter(({ tab }) => tab !== (hasShop ? 'watching' : 'inventory'));
  if (isLocked) return null; // each of them would lead back to the one page that they have
  return (
    <nav className="tabs" aria-label="Main">
      <ul>
        {tabs.map(({ tab, label, icon, href }) => (
          <li key={tab}>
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

/** What this phone has not sent yet. */
function Unsent() {
  const unsent = useWaiting().filter(({ state }) => state !== 'done');
  const stuck = unsent.filter(({ state }) => state !== 'waiting').length;
  if (unsent.length === 0) return null;
  return (
    <Link className={`badge unsent${stuck > 0 ? ' bad' : ''}`} href="/waiting">
      {stuck > 0 ? `${stuck} ${stuck === 1 ? 'needs' : 'need'} you` : `${unsent.length} waiting`}
    </Link>
  );
}

function NoConnection() {
  const isOffline = useIsOffline();
  const hasShop = useShop() !== undefined;
  if (!isOffline) return null;
  return (
    <p className="no-connection" role="status">
      No connection. {hasShop && 'You can scan, add and sell. The rest needs a connection.'}
    </p>
  );
}
