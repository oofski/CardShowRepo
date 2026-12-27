import { type NextRequest, NextResponse } from 'next/server';

import { policyFor } from './src/server/policy.ts';
import { webConfig } from './src/server/settings.ts';

/** Gives each page its policy, with a new number that only its own scripts know. */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const policy = policyFor(nonce, webConfig());
  const headers = new Headers(request.headers);
  headers.set('content-security-policy', policy); // Next takes the number for its scripts from here
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

// Read while it is built, so it has to be a plain text.
export const config = { matcher: '/((?!_next/static/|icons/|sw\\.js$|health$).*)' };
