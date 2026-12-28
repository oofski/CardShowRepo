import type { WebConfig } from './settings.ts';

const isDevelopment = process.env.NODE_ENV === 'development';

/**
 * What a page may load and whom it may ask. The sign-in is in the storage of the page, so a script of somebody else
 * would be that person.
 */
export function policyFor(nonce: string, { settings, isDeployed }: WebConfig): string {
  const { apiUrl, authUrl, storageOrigin, sentryDsn, turnstileKey, stripeKey } = settings;
  const ours = [apiUrl, authUrl, storageOrigin, sentryDsn].filter((url) => url !== undefined);
  // With a key only. Not tried with a real account at either of them.
  const frames = [
    ...(turnstileKey === undefined ? [] : ['https://challenges.cloudflare.com']),
    ...(stripeKey === undefined
      ? []
      : ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com']),
  ];
  const asked = new Set([
    ...ours.map((url) => new URL(url).origin),
    ...(turnstileKey === undefined ? [] : ['https://challenges.cloudflare.com']),
    ...(stripeKey === undefined ? [] : ['https://api.stripe.com']),
  ]);
  return [
    `default-src 'none'`,
    // 'strict-dynamic': a script of ours may load more, which is how Next loads the screens.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDevelopment ? ` 'unsafe-eval'` : ''}`,
    `style-src 'self' ${isDevelopment ? `'unsafe-inline'` : `'nonce-${nonce}'`}`,
    `connect-src 'self' ${[...asked].join(' ')}`,
    `img-src 'self' blob: data: ${storageOrigin}`,
    `font-src 'self'`,
    `media-src 'self' blob:`,
    `manifest-src 'self'`,
    `worker-src 'self'`,
    ...(frames.length > 0 ? [`frame-src ${frames.join(' ')}`] : []),
    `form-action 'self'`,
    `base-uri 'none'`,
    `frame-ancestors 'none'`,
    ...(isDeployed ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

/**
 * For the files of the app and for the service worker. A worker has the policy of its own file and not that of the page,
 * and the one that reads codes would load its reader from somewhere else if we forgot to tell it where ours is.
 */
export const FILE_POLICY = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'";
