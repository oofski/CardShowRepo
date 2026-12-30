import '../screens/browse/browse.css';
import type { ReactNode } from 'react';

import { Brand } from '../look/Brand.tsx';
import { FindCards, LookUpWords, SIGN_IN } from '../parts/FindCards.tsx';
import { Icon } from '../parts/icons.tsx';
import type { Tab } from '../screens.ts';
import { menuOf } from '../side.ts';
import { VERSION } from '../version.ts';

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
        <div className="brand-line">
          <a className="brand-app" href="/">
            <Brand appName={appName} />
          </a>
        </div>
        <ul>
          {menuOf().map((one) => (
            <li key={one.tab} className={one.only}>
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
      <FindCards
        lookUp={
          <a className="look-up" href="/look-up">
            <LookUpWords />
          </a>
        }
      >
        <Person />
      </FindCards>
      <header className="top">
        <div className="top-row">
          {back !== undefined && (
            <a className="icon-button" href={back} aria-label="Back">
              <Icon name="back" />
            </a>
          )}
          <h1 className="title">{title}</h1>
          <div className="top-end">
            {back === undefined && <Person className="only-narrow" />}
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

const Person = ({ className = '' }: { className?: string }) => (
  <a className={`sign-in ${className}`} href="/account" aria-label={SIGN_IN}>
    Sign in
  </a>
);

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
