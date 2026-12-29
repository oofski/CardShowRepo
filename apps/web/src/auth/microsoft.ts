import { type Auth, AuthError } from './session.ts';

// Signing in with Microsoft, over Supabase Auth. https://supabase.com/docs/guides/auth/sessions/pkce-flow

/** The only page that Microsoft's answer comes back to. */
const PORTAL = '/portal';
/** In this tab only. Two that are at Microsoft at the same moment have a verifier each, and it is still here afterwards. */
const KEY = 'microsoft';
const KEPT_MS = 10 * 60_000;
/** Stands there instead while the code is on its way. The next start finds it when somebody loads the page meanwhile. */
const USED = 'used';

/** Why nobody is signed in. offline: no answer came, and perhaps the code is used up. */
export type Problem = 'stopped' | 'late' | 'not_ours' | 'no_email' | 'offline' | 'failed';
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
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, madeAt: Date.now() }));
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
  const found = sessionStorage.getItem(KEY);
  if (found === null) return undefined;
  sessionStorage.removeItem(KEY);
  const { verifier, madeAt } = JSON.parse(found) as { verifier: string; madeAt: number }; // only we write it
  const age = Date.now() - madeAt;
  return age >= 0 && age < KEPT_MS ? verifier : null;
}

/** Codes of Microsoft for "not an account of this company" and "nobody has let this person use it". */
const NOT_OURS = /AADSTS(?:50020|50105|50177|90072)\b/;
/** Supabase forgets a sign-in after five minutes. */
const FORGOTTEN = /^(?:bad_oauth_state$|flow_state_)/;

function problemIn(query: URLSearchParams): Problem {
  const [error, code] = [query.get('error'), query.get('error_code')];
  const words = query.get('error_description') ?? '';
  // Microsoft does not stand up for the address.
  if (code === 'provider_email_needs_verification' || NOT_OURS.test(words)) return 'not_ours';
  if (FORGOTTEN.test(code ?? '')) return 'late';
  // Only the words tell it from a secret that has run out.
  if (/getting user email/i.test(words)) return 'no_email';
  return error === 'access_denied' && code === null ? 'stopped' : 'failed';
}

/** Tokens come with a link that somebody else has made. We never read them, and they are worth more than a code. */
const HAS_ANSWER = /[?&#](?:code|error|access_token)=/;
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
  if (sessionStorage.getItem(KEY) === USED) {
    sessionStorage.removeItem(KEY);
    return { problem: 'failed' };
  }
  const verifier = isBack || isOld() ? takeVerifier() : undefined;
  if (!isBack || verifier === undefined) return undefined;
  if (query.has('error')) return { problem: problemIn(query) };
  if (verifier === null) return { problem: 'late' };
  const code = query.get('code');
  if (!code) return { problem: 'failed' };
  sessionStorage.setItem(KEY, USED);
  return { code, verifier };
}

/** One that nobody came back for. With a newer one somebody can still go on, with the button that leads forward. */
function isOld(): boolean {
  const { madeAt } = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as { madeAt?: number };
  return madeAt !== undefined && Date.now() - madeAt >= KEPT_MS;
}

/** Signs in. The code and the tokens never get into a log. */
export async function finishMicrosoft(
  auth: Auth,
  { code, verifier }: Arrival,
): Promise<Problem | undefined> {
  try {
    const body = { auth_code: code, code_verifier: verifier };
    const tokens = await auth.ask('POST', '/token?grant_type=pkce', { body });
    sessionStorage.removeItem(KEY); // first, because the page begins anew with the person
    auth.take(tokens);
    return undefined;
  } catch (error) {
    const code = error instanceof AuthError ? error.code : ''; // '': the phone has no room for it
    // Loading the page again ends the request too, and then only what stands there can say that something went wrong.
    if (code === 'offline') return 'offline';
    sessionStorage.removeItem(KEY);
    return FORGOTTEN.test(code) ? 'late' : 'failed';
  }
}
