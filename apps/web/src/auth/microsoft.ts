import { type Auth, AuthError } from './session.ts';

// Signing in with Microsoft, over Supabase Auth. https://supabase.com/docs/guides/auth/sessions/pkce-flow

/** The only page that Microsoft's answer comes back to. */
const PORTAL = '/portal';
const KEY = 'microsoft';
const KEPT_MS = 10 * 60_000;

/** Why nobody is signed in. offline: no answer came, and perhaps the code is used up. */
export type Problem = 'stopped' | 'late' | 'not_ours' | 'offline' | 'failed';
export interface Arrival {
  code: string;
  verifier: string;
}

const inAddress = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/**
 * Where to go to sign in. The verifier stays on this phone, and only its hash goes along. So a code is good for nobody who
 * did not begin here, and nobody can sign somebody else in with a link.
 */
export async function startMicrosoft(authUrl: string): Promise<string> {
  const verifier = inAddress(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  localStorage.setItem(KEY, JSON.stringify({ verifier, madeAt: Date.now() }));
  const query = new URLSearchParams({
    provider: 'azure', // the name of Supabase for Microsoft
    scopes: 'email',
    redirect_to: location.origin + PORTAL,
    code_challenge: inAddress(new Uint8Array(hash)),
    code_challenge_method: 's256',
    // Otherwise whoever has signed out to use another account is back in the same one at once.
    prompt: 'select_account',
  });
  return `${authUrl}/authorize?${query.toString()}`;
}

/** Can be read once. null = it is too old. undefined = nobody began here. */
function takeVerifier(): string | null | undefined {
  const found = localStorage.getItem(KEY);
  if (found === null) return undefined;
  localStorage.removeItem(KEY);
  const { verifier, madeAt } = JSON.parse(found) as { verifier: string; madeAt: number }; // only we write it
  const age = Date.now() - madeAt;
  return age >= 0 && age < KEPT_MS ? verifier : null;
}

/** Codes of Microsoft for "not an account of this company" and "nobody has let this person use it". */
const NOT_OURS = /AADSTS(?:50020|50105|50177|90072)\b/;

function problemIn(query: URLSearchParams): Problem {
  const [error, code] = [query.get('error'), query.get('error_code')];
  // Microsoft does not stand up for the address.
  if (code === 'provider_email_needs_verification') return 'not_ours';
  if (NOT_OURS.test(query.get('error_description') ?? '')) return 'not_ours';
  return error === 'access_denied' && code === null ? 'stopped' : 'failed';
}

const HAS_ANSWER = /[?&#](?:code|error)=/;
/** Whether somebody comes back from Microsoft, or follows a link that looks so. */
export const isArriving = (): boolean => HAS_ANSWER.test(location.search + location.hash);

/**
 * What has come back with the address, which is clean again afterwards: a code does not belong into the history or a
 * picture of the screen. `strip` writes the address. undefined: nobody began here, whatever the address says.
 */
export function takeArrival(
  strip: (href: string) => void,
): Arrival | { problem: Problem } | undefined {
  // A mistake stands behind the "?", behind the "#" or in both places.
  const query = new URLSearchParams(`${location.search.slice(1)}&${location.hash.slice(1)}`);
  const isBack = isArriving();
  if (isBack) strip(PORTAL);
  const verifier = isBack || isOld() ? takeVerifier() : undefined;
  if (!isBack || verifier === undefined) return undefined;
  if (query.has('error')) return { problem: problemIn(query) };
  return verifier === null ? { problem: 'late' } : { code: query.get('code') ?? '', verifier };
}

/** One that nobody came back for. A newer one can belong to another tab, which is at Microsoft at this moment. */
function isOld(): boolean {
  const { madeAt } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { madeAt?: number };
  return madeAt !== undefined && Date.now() - madeAt >= KEPT_MS;
}

/** Signs in. The code and the tokens never get into a log. */
export async function finishMicrosoft(
  auth: Auth,
  { code, verifier }: Arrival,
): Promise<Problem | undefined> {
  try {
    const body = { auth_code: code, code_verifier: verifier };
    auth.take(await auth.ask('POST', '/token?grant_type=pkce', { body }));
    return undefined;
  } catch (error) {
    if (!(error instanceof AuthError)) return 'failed'; // the phone has no room for it
    if (error.status === 0 || error.code === 'offline') return 'offline';
    return error.code.startsWith('flow_state_') ? 'late' : 'failed';
  }
}
