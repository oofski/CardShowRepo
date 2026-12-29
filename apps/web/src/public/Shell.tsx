import '../screens/browse/browse.css';
import type { ReactNode } from 'react';

import { Icon, type IconName } from '../parts/icons.tsx';
import type { Tab } from '../screens.ts';
import { VERSION } from '../version.ts';

/** As <Frame> shows them to a stranger. The last one only on a computer. */
const TABS: { tab: Tab; label: string; icon: IconName; href: string }[] = [
  { tab: 'cards', label: 'Cards', icon: 'grid', href: '/cards' },
  { tab: 'booths', label: 'Booths', icon: 'booth', href: '/shows' },
  { tab: 'sell', label: 'Sell', icon: 'scan', href: '/sell' },
  { tab: 'watching', label: 'Watching', icon: 'heart', href: '/watching' },
  { tab: 'deals', label: 'Deals', icon: 'deals', href: '/deals' },
  { tab: 'collection', label: 'My collection', icon: 'collection', href: '/collection' },
];

interface ShellProps {
  appName: string;
  title: string;
  tab: Tab;
  /** Where the arrow leads. Without it, the person is there. */
  back?: string;
  icons?: ReactNode;
  bar?: ReactNode;
  children: ReactNode;
}

/**
 * What the web server draws around a public page, until the app takes over. It looks like <Frame>, or the page would jump
 * then. A test compares the two.
 *
 * Nothing in this folder uses a part of the app that has 'use client', but only <App> itself. Else the build cuts the app
 * into other pieces, and every phone loads a hundred kilobytes more.
 */
export function Shell({ appName, title, tab, back, icons, bar, children }: ShellProps) {
  return (
    <div className={bar ? 'frame has-bar' : 'frame'}>
      <nav className="tabs" aria-label="Main">
        <a className="brand-app" href="/">
          {appName}
        </a>
        <ul>
          {TABS.map((one) => (
            <li key={one.tab} className={one.tab === 'collection' ? 'only-wide' : undefined}>
              <a href={one.href} aria-current={one.tab === tab ? 'page' : undefined}>
                <Icon name={one.icon} />
                {one.label}
              </a>
            </li>
          ))}
        </ul>
        <a className="version-app" href="/whats-new">
          Version {VERSION}
        </a>
      </nav>
      <header className="top">
        <div className="top-row">
          {back !== undefined && (
            <a className="icon-button" href={back} aria-label="Back">
              <Icon name="back" />
            </a>
          )}
          <h1 className="title">{title}</h1>
          <div className="top-end">
            {back === undefined && (
              <a className="icon-button" href="/account" aria-label="Sign in, or your account">
                <Icon name="person" />
              </a>
            )}
            {icons}
          </div>
        </div>
      </header>
      <main>{children}</main>
      {bar && (
        <div className="bar">
          <div className="bar-inside">{bar}</div>
        </div>
      )}
    </div>
  );
}

/** Where the app has a heart. Nobody can follow anything before it is there. */
export function StillHeart({ isInTop = false }: { isInTop?: boolean }) {
  return (
    <span className={isInTop ? 'icon-button heart-top' : 'heart'} aria-hidden="true">
      <span>
        <Icon name="heart" />
      </span>
    </span>
  );
}

/** The one thing to do on a page. */
export function MainLink({ href, children }: { href: string; children: string }) {
  return (
    <a className="button main" href={href}>
      <span>{children}</span>
    </a>
  );
}
