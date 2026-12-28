import { type NextRequest, NextResponse } from 'next/server';

import { policyFor } from './src/server/policy.ts';
import { webConfig } from './src/server/settings.ts';

/**
 * Gives each page its policy, with a new number that only its own scripts know. www.<our domain> and every address of before
 * lead to the present one: the sign-in, what waits on the phone and the installed app belong to one address.
 */
export function proxy(request: NextRequest): NextResponse {
  const { appUrl, formerHosts } = webConfig().site;
  const own = new URL(appUrl);
  if (
    [`www.${own.host}`, ...formerHosts].includes(request.headers.get('host')?.toLowerCase() ?? '')
  ) {
    const { pathname, search } = new URL(request.url);
    // Put together as a text: new URL('//evil.example', own) is another site.
    return NextResponse.redirect(own.origin + pathname + search, 308);
  }
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const policy = policyFor(nonce, webConfig());
  const headers = new Headers(request.headers);
  headers.set('content-security-policy', policy); // Next takes the number for its scripts from here
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

// Read while it is built, so it has to be a plain text.
export const config = { matcher: '/((?!_next/static/|icons/|site/|sw\\.js$|health$).*)' };
