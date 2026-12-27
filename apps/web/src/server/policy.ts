import type { AppSettings } from './settings.ts';

const isDevelopment = process.env.NODE_ENV === 'development';

export function policyFor(nonce: string, settings: AppSettings): string {
  const origins = [settings.apiUrl, settings.authUrl, settings.storageOrigin].map(
    (url) => new URL(url).origin,
  );
  return [
    `default-src 'none'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDevelopment ? ` 'unsafe-eval'` : ''}`,
    `style-src 'self' ${isDevelopment ? `'unsafe-inline'` : `'nonce-${nonce}'`}`,
    `connect-src 'self' ${[...new Set(origins)].join(' ')}`,
    `img-src 'self' blob: data: ${settings.storageOrigin}`,
    `font-src 'self'`,
    `manifest-src 'self'`,
    `worker-src 'self'`,
    `media-src 'self' blob:`,
    `form-action 'self'`,
    `base-uri 'none'`,
    `frame-ancestors 'none'`,
  ].join('; ');
}
