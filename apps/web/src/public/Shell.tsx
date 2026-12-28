import '../screens/browse/browse.css';
import type { ReactNode } from 'react';

import { IconButton } from '../parts/Button.tsx';
import { Icon, type IconName } from '../parts/icons.tsx';
import type { Tab } from '../screens.ts';

/** As <Frame> shows them to a stranger. */
const TABS: { tab: Tab; label: string; icon: IconName; href: string }[] = [
  { tab: 'cards', label: 'Cards', icon: 'grid', href: '/cards' },
  { tab: 'booths', label: 'Booths', icon: 'booth', href: '/shows' },
  { tab: 'sell', label: 'Sell', icon: 'scan', href: '/sell' },
  { tab: 'watching', label: 'Watching', icon: 'heart', href: '/watching' },
  { tab: 'deals', label: 'Deals', icon: 'deals', href: '/deals' },
];

interface ShellProps {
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
 */
export function Shell({ title, tab, back, icons, bar, children }: ShellProps) {
  return (
    <div className={bar ? 'frame has-bar' : 'frame'}>
      <nav className="tabs" aria-label="Main">
        <ul>
          {TABS.map((one) => (
            <li key={one.tab}>
              <a href={one.href} aria-current={one.tab === tab ? 'page' : undefined}>
                <Icon name={one.icon} />
                {one.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <header className="top">
        <div className="top-row">
          {back !== undefined && <IconButton icon="back" label="Back" href={back} />}
          <h1 className="title">{title}</h1>
          <div className="top-end">
            {back === undefined && (
              <IconButton icon="person" label="Sign in, or your account" href="/account" />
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
