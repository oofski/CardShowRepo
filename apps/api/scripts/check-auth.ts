// Signs up on the real local sign-in server and creates an account in our API with that token. The tests
// use a stand-in for the server (packages/providers/src/testing), so this shows that the two agree.
// Needs the containers of `npm run dev`. Cleans up after itself.
import { deepStrictEqual, ok, rejects } from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { businessConfig, loadConfig } from '@app/config';
import { createJobSender, createPool } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { z } from 'zod';

import { buildApp } from '../src/app.ts';

const config = loadConfig(process.env);
const isLocalDatabase = config.database.tls === false; // TLS is used with every other machine
if (!config.isLocal || !isLocalDatabase || !config.auth.url.startsWith('http://127.0.0.1:')) {
  throw new Error('This creates and deletes users, so it only runs on local servers.');
}
const mailUrl = `http://127.0.0.1:${process.env['MAIL_PORT'] || '54331'}/api/v1`;
const phone = '+12025550109'; // kept free for this script, see GOTRUE_SMS_TEST_OTP in compose.yaml
const email = `Check-${randomUUID()}@example.com`;
const password = randomUUID();

async function ask(method: string, url: string, body?: object, token?: string): Promise<unknown> {
  const response = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer: unknown = await response.json();
  if (!response.ok) throw new Error(`${method} ${url}: ${JSON.stringify(answer)}`);
  return answer;
}
const askAuth = (method: string, path: string, body?: object, token?: string) =>
  ask(method, config.auth.url + path, body, token);

const readSession = (answer: unknown) =>
  z.object({ access_token: z.string(), refresh_token: z.string() }).parse(answer);
const signIn = async () =>
  readSession(await askAuth('POST', '/token?grant_type=password', { email, password }))
    .access_token;

/** The code that an app on a phone shows for a secret (RFC 6238). */
function codeFor(secret: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (one) => letters.indexOf(one).toString(2).padStart(5, '0')).join(
    '',
  );
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const number = hash.readUInt32BE((hash[19] ?? 0) & 15) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** The three requests of the RUNBOOK. The answer is a sign-in with a second factor. */
async function addFactor(token: string) {
  const added = await askAuth('POST', '/factors', { factor_type: 'totp' }, token);
  const { id, totp } = z
    .object({ id: z.string(), totp: z.object({ secret: z.string() }) })
    .parse(added);
  const asked = await askAuth('POST', `/factors/${id}/challenge`, {}, token);
  const challenge = z.object({ id: z.string() }).parse(asked);
  const answer = { challenge_id: challenge.id, code: codeFor(totp.secret) };
  return readSession(await askAuth('POST', `/factors/${id}/verify`, answer, token));
}

/** When the code of a second factor was typed, and when the token was made. */
function timesIn(token: string) {
  const claims: unknown = JSON.parse(
    Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
  );
  const { iat, amr } = z
    .object({
      iat: z.number(),
      amr: z.array(z.object({ method: z.string(), timestamp: z.number() })),
    })
    .parse(claims);
  return { made: iat, typed: amr.find(({ method }) => method === 'totp')?.timestamp };
}

/** The status of a sign-in from this address. Without one the local server does not count (compose.yaml). */
async function tryPassword(address: string, typed: string): Promise<number> {
  const response = await fetch(`${config.auth.url}/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': address },
    body: JSON.stringify({ email, password: typed }),
  });
  await response.arrayBuffer();
  return response.status;
}
const makeAddress = () => `2001:db8::${randomUUID().slice(0, 4)}`;

/** The code that somebody types in the app. */
async function readMailedCode(): Promise<string> {
  const found = await ask('GET', `${mailUrl}/search?query=${encodeURIComponent(`to:${email}`)}`);
  const list = z.object({ messages: z.array(z.object({ ID: z.string() })).min(1) }).parse(found);
  const mail = await ask('GET', `${mailUrl}/message/${list.messages[0]?.ID}`);
  const { Text: text } = z.object({ Text: z.string() }).parse(mail);
  const code = /\b\d{8}\b/.exec(text)?.[0];
  if (code === undefined || text.includes('http')) {
    throw new Error('The mail needs a code of 8 digits, and no link (supabase/templates).');
  }
  return code;
}

const pool = createPool(config.database, {
  applicationName: 'check-auth',
  onConnectionError: (code) => process.stderr.write(`${code}\n`),
});
async function removeUsers(): Promise<void> {
  // Also what an earlier run left behind, because the number belongs to one user at a time. Each _ is one
  // character of the random id, so this matches no user that someone made by hand.
  const { rows } = await pool.query<{ id: string }>(
    `delete from auth.users where email like 'check-________-____-____-____-____________@example.com' returning id`,
  );
  const ids = rows.map((row) => row.id);
  await pool.query('delete from app.audit_log where entity_id = any($1)', [ids]);
  await pool.query('delete from app.users where id = any($1)', [ids]);
}

const auth = createSupabaseAuth(config.auth);
const app = await buildApp({
  logger: createLogger({ service: 'check-auth', level: 'warn', rawErrorMessages: true }),
  reportError: () => {},
  isDatabaseReady: async () => true,
  serveDocs: false,
  pool,
  auth,
  payments: createFakePayments().provider,
  storage: createSupabaseStorage({ ...config.storage, maxBytes: 0 }), // not used here
  jobs: createJobSender(config.database, () => {}),
  adminsNeedSecondFactor: true,
  limits: businessConfig.limits,
  clientAddress: config.clientAddress,
  isLocal: config.isLocal,
  appOrigin: config.appUrl,
});
const callMe = async (method: 'GET' | 'POST', token: string, body?: object) => {
  const headers = { authorization: `Bearer ${token}` };
  const response = await app.inject({ method, url: '/v1/me', headers, ...(body && { body }) });
  return response.json<Record<string, unknown>>();
};
const signOut = async (token: string) => {
  const headers = { authorization: `Bearer ${token}` };
  return (await app.inject({ method: 'POST', url: '/v1/me/sign-out', headers })).statusCode;
};

try {
  await removeUsers();
  deepStrictEqual(await auth.findProblems(), []);

  await askAuth('POST', '/signup', { email, password });
  await askAuth('POST', '/verify', { type: 'signup', email, token: await readMailedCode() });
  const first = await signIn();
  const handle = `check_${randomUUID().slice(0, 8)}`;
  const confirmedAge = businessConfig.minimumAge;
  const me = await callMe('POST', first, { handle, displayName: 'Check', confirmedAge });
  deepStrictEqual(
    [me['email'], me['phone'], me['verificationLevel']],
    [email.toLowerCase(), null, 0],
  );

  // The number counts once its code is entered, and not before.
  await askAuth('PUT', '/user', { phone }, first);
  deepStrictEqual((await callMe('GET', await signIn()))['verificationLevel'], 0);
  await askAuth('POST', '/verify', { type: 'phone_change', phone, token: '123456' });
  const confirmed = await callMe('GET', await signIn());
  deepStrictEqual([confirmed['phone'], confirmed['verificationLevel']], [phone, 1]);

  // It counts for the sign-in that had it, and not for the next one with only the password.
  const strong = await addFactor(await signIn());
  const second = [await callMe('GET', strong.access_token), await callMe('GET', await signIn())];
  deepStrictEqual(
    second.map((one) => one['hasSecondFactor']),
    [true, false],
  );
  // A new token keeps the time of the code. Otherwise it would never be too old, however long ago it was.
  await setTimeout(1_100);
  const body = { refresh_token: strong.refresh_token };
  const renewed = readSession(await askAuth('POST', '/token?grant_type=refresh_token', body));
  const [before, after] = [timesIn(strong.access_token), timesIn(renewed.access_token)];
  ok(before.typed !== undefined && after.made > before.made);
  deepStrictEqual(after.typed, before.typed);

  // A sign-in keeps its time too, so all of them end at once, and somebody who signs in right after gets in.
  const [lost, mine] = [renewed.access_token, await signIn()];
  deepStrictEqual(await signOut(mine), 204);
  const again = await signIn();
  const left = [await callMe('GET', lost), await callMe('GET', mine), await callMe('GET', again)];
  deepStrictEqual(
    left.map((one) => one['email']),
    [undefined, undefined, email.toLowerCase()],
  );
  await rejects(askAuth('GET', '/user', undefined, lost), /session_not_found/);

  // Whoever guesses passwords is stopped, and nobody at another address.
  const [thief, owner] = [makeAddress(), makeAddress()];
  const guesses = await Promise.all(
    Array.from({ length: 40 }, () => tryPassword(thief, randomUUID())),
  );
  deepStrictEqual(new Set(guesses), new Set([400, 429]));
  deepStrictEqual(await tryPassword(owner, password), 200);

  process.stdout.write(
    'Sign-up, email, phone, level, second factor, sign-out and wrong passwords: the real sign-in server works.\n',
  );
} finally {
  await removeUsers();
  await app.close();
  await pool.end();
}
