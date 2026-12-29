import type { ComponentProps, ReactNode } from 'react';

import { Icon } from './icons.tsx';

interface FindCardsProps {
  /** Without it the browser opens All cards by itself, as a new page. */
  onSubmit?: ComponentProps<'form'>['onSubmit'];
  /** What somebody has typed into the one that was here before. */
  begun?: Pick<ComponentProps<'input'>, 'defaultValue' | 'autoFocus'> | undefined;
  /** The bell and the person. */
  children: ReactNode;
}

/**
 * The search for cards on every page of a computer, always in the place that it has on All cards. It asks for nothing
 * while somebody types. The web server draws it too, so it has no 'use client', see Shell.tsx.
 */
export function FindCards({ onSubmit, begun, children }: FindCardsProps) {
  return (
    <div className="find-cards">
      <form className="search" role="search" action="/cards" onSubmit={onSubmit}>
        <Icon name="search" />
        <input
          id="find-cards"
          type="search"
          name="q"
          autoComplete="off"
          aria-label="Search cards"
          placeholder="Search all cards by player, set or number"
          {...begun}
        />
      </form>
      {children}
    </div>
  );
}
