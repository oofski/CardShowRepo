import './site.css';
import type { ReactNode } from 'react';

import type { Answer } from '../api/call.ts';

type Settings = Answer<'GET /v1/settings'>;

/** What every page of the website gets (src/server/website.ts). */
export interface Known {
  appName: string;
  supportEmail: string;
  /** There is a text that holds, or one that is announced. */
  hasTerms: boolean;
  hasPrivacy: boolean;
  /**
   * undefined: the API has never answered this server, and the next four are missing too. Then a page says nothing that is
   * only true with payments, or only without them.
   */
  payments: boolean | undefined;
  minimumAge: number | undefined;
  times: Settings['times'] | undefined;
  /** The smallest first. */
  plans: Settings['plans'];
  /** Phones can get news while the app is closed. */
  hasPhoneNews: boolean;
}

const LINKS = [
  { href: '/cards', label: 'Cards' },
  { href: '/shows', label: 'Shows' },
  { href: '/how-it-works', label: 'How it works' },
  { href: '/plans', label: 'What it costs' },
] as const;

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
  const { appName, supportEmail, hasTerms, hasPrivacy } = known;
  return (
    <div className="site">
      <header className="top">
        <div className="top-row">
          <a className="title site-name" href="/">
            {appName}
          </a>
          <nav className="site-links" aria-label="Main">
            {LINKS.map(({ href, label }) => (
              <a key={href} href={href} aria-current={href === here ? 'page' : undefined}>
                {label}
              </a>
            ))}
          </nav>
          <a className="button second" href="/sign-in">
            Sign in
          </a>
        </div>
      </header>
      <main>{children}</main>
      <footer className="site-foot">
        <nav aria-label="All pages">
          <ul>
            {LINKS.map(({ href, label }) => (
              <li key={href}>
                <a href={href}>{label}</a>
              </li>
            ))}
            <li>
              <a href="/sign-up">Sign up</a>
            </li>
            {hasTerms && (
              <li>
                <a href="/terms">Terms</a>
              </li>
            )}
            {hasPrivacy && (
              <li>
                <a href="/privacy">Privacy</a>
              </li>
            )}
          </ul>
        </nav>
        <p>
          Questions? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
        </p>
      </footer>
    </div>
  );
}
