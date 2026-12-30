import type { ComponentProps, ReactNode } from 'react';

import { Icon } from './icons.tsx';

interface FindCardsProps {
  /** Without it the browser opens All cards by itself, as a new page. */
  onSubmit?: ComponentProps<'form'>['onSubmit'];
  /** What it finds, when that is not every card, and what hears of each letter. */
  about?: { label: string; placeholder: string; onText?: (text: string) => void } | undefined;
  /** What somebody has typed into the one that was here before. */
  begun?: Pick<ComponentProps<'input'>, 'defaultValue' | 'autoFocus'> | undefined;
  /** The link to look up a slab, at the end of the field. */
  lookUp: ReactNode;
  /** The bell and the person. */
  children: ReactNode;
}

/** For a screen reader. Somebody can be signed in while the page does not know it yet. */
export const SIGN_IN = 'Sign in, or your account';

/** What stands in that link. */
export const LookUpWords = () => (
  <>
    <Icon name="scan" />
    <span>Look up a slab</span>
  </>
);

/**
 * The search for cards on every page of a computer, always in the place that it has on All cards. It asks for nothing
 * while somebody types. The web server draws it too, so it has no 'use client', see Shell.tsx.
 */
export function FindCards({ onSubmit, about, begun, lookUp, children }: FindCardsProps) {
  const onText = about?.onText;
  return (
    <div className="find-cards">
      <form className="search" role="search" action="/cards" onSubmit={onSubmit}>
        <Icon name="search" />
        <input
          id="find-cards"
          type="search"
          name="q"
          autoComplete="off"
          aria-label={about?.label ?? 'Search cards'}
          placeholder={about?.placeholder ?? 'Search all cards by player, set or number'}
          onInput={onText && ((event) => onText(event.currentTarget.value))}
          {...begun}
        />
        {lookUp}
      </form>
      {children}
    </div>
  );
}
