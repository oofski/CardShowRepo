import '../screens/browse/browse.css';
import type { ComponentProps, ReactNode } from 'react';

import { Brand } from '../look/Brand.tsx';
import { FindCards, LookUpWords, SIGN_IN } from '../parts/FindCards.tsx';
import { Icon } from '../parts/icons.tsx';
import type { Tab } from '../screens.ts';
import { menuOf } from '../side.ts';
import { VERSION } from '../version.ts';

interface ShellProps {
  appName: string;
  /** Without it the page has its <h1> itself, and a phone the logo or the arrow above it. */
  title?: string;
  tab: Tab;
  /** What the search of a computer finds here, when that is not every card, and at which show. */
  find?: ComponentProps<typeof FindCards>['about'];
  showId?: string | undefined;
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
export function Shell({
  appName,
  title,
  tab,
  find,
  showId,
  back,
  icons,
  bar,
  children,
}: ShellProps) {
  const isBare = title === undefined;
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
        about={find}
        lookUp={
          <>
            {showId !== undefined && <input type="hidden" name="showId" value={showId} />}
            <a className="look-up" href="/look-up">
              <LookUpWords />
            </a>
          </>
        }
      >
        <Person />
      </FindCards>
      <header className={isBare ? 'top bare' : 'top'}>
        <div className="top-row">
          {back !== undefined && (
            <a
              className={`icon-button${isBare ? ' only-narrow' : ''}`}
              href={back}
              aria-label="Back"
            >
              <Icon name="back" />
            </a>
          )}
          {isBare ? (
            back === undefined && (
              <div className="phone-top only-narrow">
                <Brand appName={appName} />
              </div>
            )
          ) : (
            <h1 className="title">{title}</h1>
          )}
          <div className="top-end">
            {(back === undefined || isBare) && <Person className="only-narrow" />}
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
