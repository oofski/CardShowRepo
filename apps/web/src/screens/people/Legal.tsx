'use client';
import { now } from '../../api/clock.ts';
import { inForce } from '../../legal.ts';
import { useServices } from '../../services.tsx';

/** The terms and the rules for data, as soon as they hold. */
export function Legal() {
  const { terms, privacy } = useServices().app;
  const [hasTerms, hasPrivacy] = [terms, privacy].map((one) => inForce(one, now()) !== undefined);
  const link = (path: string, name: string) => (
    <a href={path} target="_blank" rel="noopener noreferrer">
      {name}
    </a>
  );
  if (!hasTerms && !hasPrivacy) return null;
  return (
    <p className="muted">
      Please read {hasTerms && link('/terms', 'our terms')}
      {hasTerms && hasPrivacy && ' and '}
      {hasPrivacy && link('/privacy', 'what we do with your data')}.
    </p>
  );
}
