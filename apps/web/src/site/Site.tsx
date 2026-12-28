import './site.css';
import type { ReactNode } from 'react';

import type { Answer } from '../api/call.ts';

type Settings = Answer<'GET /v1/settings'>;

/** What every page of the website gets (src/server/website.ts). */
export interface Known {
  appName: string;
  supportEmail: string;
  /** false: the app is coming soon. Then a page asks people to join the waitlist, and never leads into the app. */
  isOpen: boolean;
  /** There is a text that holds, or one that is announced. */
  hasTerms: boolean;
  hasPrivacy: boolean;
  /**
   * undefined: the API has never answered this server, and the next five are missing too. Then a page says nothing that is
   * only true with payments, or only without them.
   */
  payments: boolean | undefined;
  minimumAge: number | undefined;
  times: Settings['times'] | undefined;
  /** What a card payment costs, for the example on the page of the prices. */
  processing: Settings['processing'] | undefined;
  /** The smallest first. */
  plans: Settings['plans'];
  /** Phones can get news while the app is closed. */
  hasPhoneNews: boolean;
}

const PAGES = [
  { href: '/for-sellers', label: 'For sellers' },
  { href: '/for-buyers', label: 'For buyers' },
  { href: '/pricing', label: 'Pricing' },
];
const CARDS = { href: '/cards', label: 'Cards' };

/**
 * The frame of every page of the website. `here` is its address. It has no script of its own, and all links are plain
 * ones: whether /cards comes from the phone is for the service worker to say.
 *
 * The server does not know who is signed in. "Sign in" leads them on into the app.
 */
export function Site({
  known,
  here,
  children,
}: {
  known: Known;
  here: string;
  children: ReactNode;
}) {
  const { appName, supportEmail, isOpen, hasTerms, hasPrivacy } = known;
  const join = isOpen
    ? { href: '/sign-up', label: 'Sign up' }
    : { href: '/waitlist', label: 'Join the waitlist' };
  const foot = [
    ...(isOpen ? [CARDS, { href: '/shows', label: 'Shows' }] : []),
    ...PAGES,
    join,
    ...(hasTerms ? [{ href: '/terms', label: 'Terms' }] : []),
    ...(hasPrivacy ? [{ href: '/privacy', label: 'Privacy' }] : []),
  ];
  return (
    <div className="site">
      <header className="head">
        <div className="in">
          <a className="brand" href="/">
            {appName}
          </a>
          <nav className="head-links" aria-label="Main">
            {[...(isOpen ? [CARDS] : []), ...PAGES].map(({ href, label }) => (
              <a key={href} href={href} aria-current={href === here ? 'page' : undefined}>
                {label}
              </a>
            ))}
          </nav>
          {isOpen && (
            <a className="head-in" href="/sign-in">
              Sign in
            </a>
          )}
          {here !== join.href && (
            <a className="button second" href={join.href}>
              {join.label}
            </a>
          )}
        </div>
      </header>
      <main>{children}</main>
      <footer className="foot">
        <div className="in">
          <nav aria-label="All pages">
            <ul>
              {foot.map(({ href, label }) => (
                <li key={href}>
                  <a href={href}>{label}</a>
                </li>
              ))}
            </ul>
          </nav>
          <p>
            Questions? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
          </p>
          <p>
            The photo of the Mickey Mantle card is our own. The pictures of the cards from 1888 come
            from The Metropolitan Museum of Art (public domain). The other cards, people, teams,
            shops and prices in our own pictures are made up. No player, team or company on a card
            is a partner of ours.
          </p>
          {!isOpen && (
            <p>
              Do you test the app for us? <a href="/cards">Open it here</a>.
            </p>
          )}
        </div>
      </footer>
    </div>
  );
}
