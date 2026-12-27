import { type Auth, AuthError } from './session.ts';

// The second step of an admin: six digits from an app for codes. https://supabase.com/docs/guides/auth/auth-mfa/totp

interface Factor {
  id: string;
  status: 'verified' | 'unverified';
}
/** What an app for codes has to know. Whoever reads it can make the codes, so it only ever is on the page. */
export interface NewFactor {
  id: string;
  /** For the QR code. */
  uri: string;
  secret: string;
}

async function readFactors(auth: Auth): Promise<Factor[]> {
  const user = await auth.ask('GET', '/user', { token: await auth.token() });
  return (user as { factors?: Factor[] }).factors ?? [];
}

/** How many phones give codes for this person. */
export async function countFactors(auth: Auth): Promise<number> {
  return (await readFactors(auth)).filter(({ status }) => status === 'verified').length;
}

/** `appName`: how the app for codes calls it. */
export async function startFactor(auth: Auth, appName: string): Promise<NewFactor> {
  // Its secret is not shown twice, so nobody can finish an old one.
  for (const { id, status } of await readFactors(auth)) {
    if (status !== 'verified') {
      await auth.ask('DELETE', `/factors/${id}`, { token: await auth.token() });
    }
  }
  const made = await auth.ask('POST', '/factors', {
    body: { factor_type: 'totp', friendly_name: new Date().toISOString(), issuer: appName },
    token: await auth.token(),
  });
  const { id, totp } = made as { id: string; totp: Pick<NewFactor, 'uri' | 'secret'> };
  return { id, uri: totp.uri, secret: totp.secret };
}

/** The sign-in has the second step afterwards. */
export async function finishFactor(auth: Auth, id: string, code: string): Promise<void> {
  const token = await auth.token();
  const challenge = await auth.ask('POST', `/factors/${id}/challenge`, { body: {}, token });
  const body = { challenge_id: (challenge as { id: string }).id, code };
  auth.take(await auth.ask('POST', `/factors/${id}/verify`, { body, token }));
}

/** The same with any of the phones that this person has set up. */
export async function enterCode(auth: Auth, code: string): Promise<void> {
  let reason = new AuthError(404, 'mfa_factor_not_found');
  for (const { id, status } of await readFactors(auth)) {
    if (status !== 'verified') continue;
    try {
      await finishFactor(auth, id, code);
      return;
    } catch (error) {
      // It can be the code of the other phone.
      if (!(error instanceof AuthError) || error.code !== 'mfa_verification_failed') throw error;
      reason = error;
    }
  }
  throw reason;
}
