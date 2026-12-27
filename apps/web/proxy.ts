import { type NextRequest, NextResponse } from 'next/server';

import { policyFor } from './src/server/policy.ts';
import { settings } from './src/server/settings.ts';

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const policy = policyFor(nonce, settings());
  const headers = new Headers(request.headers);
  headers.set('content-security-policy', policy); // Next reads the nonce from here
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = { matcher: '/((?!_next/static/|icons/|sw\\.js|health$).*)' };
