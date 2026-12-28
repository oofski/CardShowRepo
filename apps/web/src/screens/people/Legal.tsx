'use client';
import { now } from '../../api/clock.ts';
import { inForce, termsToAgree } from '../../legal.ts';
import { Note } from '../../parts/Note.tsx';
import { useMe } from '../../person.tsx';
import { useServices } from '../../services.tsx';

/** The days of the terms and of the text about data that hold now. */
export function useLegal(): { terms: string | undefined; privacy: string | undefined } {
  const { terms, privacy } = useServices().app;
  return { terms: inForce(terms, now()), privacy: inForce(privacy, now()) };
}

/** In a tab of its own, so that what somebody has typed here stays. */
export function LegalLink({ to, children }: { to: string; children: string }) {
  return (
    <a className="out" href={to} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** The terms and the rules for data, as soon as they hold. */
export function Legal() {
  const { terms, privacy } = useLegal();
  const link = (path: string, name: string) => (
    <a href={path} target="_blank" rel="noopener noreferrer">
      {name}
    </a>
  );
  if (!terms && !privacy) return null;
  return (
    <p className="muted">
      Please read {terms && link('/terms', 'our terms')}
      {terms && privacy && ' and '}
      {privacy && link('/privacy', 'what we do with your data')}.
    </p>
  );
}

/**
 * For whoever has an account and has not said yes to the terms that hold now. It stays until they do, and nothing is
 * locked: at a show nobody should have to read a contract before they can sell a card.
 */
export function NewTerms() {
  const { terms } = useServices().app;
  if (termsToAgree(useMe()?.termsAgreed, terms, now()) === undefined) return null;
  return (
    <Note
      kind="info"
      text="We have new terms."
      action={{ label: 'Look at them', href: '/account/terms' }}
    />
  );
}
