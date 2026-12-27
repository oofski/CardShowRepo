'use client';
import { useServices } from '../../services.tsx';

/** The terms and the rules for data, as soon as there are some. */
export function Legal() {
  const { termsUrl, privacyUrl } = useServices().app;
  const link = (url: string, name: string) => (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {name}
    </a>
  );
  if (termsUrl === undefined && privacyUrl === undefined) return null;
  return (
    <p className="muted">
      Please read {termsUrl && link(termsUrl, 'our terms')}
      {termsUrl && privacyUrl && ' and '}
      {privacyUrl && link(privacyUrl, 'what we do with your data')}.
    </p>
  );
}
