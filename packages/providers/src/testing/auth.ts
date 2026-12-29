import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { exportJWK, generateKeyPair, type JWK, type JWTPayload, SignJWT } from 'jose';

export interface FakeAuthUser {
  id: string;
  /** With the plus. The server leaves it out, as Supabase does. */
  phone: string | null;
  phoneConfirmed: boolean;
  email: string | null;
  emailConfirmed: boolean;
  /** Their next token comes from a sign-in with a second factor. */
  hasSecondFactor: boolean;
  /** The address that Microsoft has named. Then their next token comes from there. null = they never came from there. */
  microsoft: string | null;
  /** The authenticator apps that they have begun to set up. */
  factors: ('verified' | 'unverified')[];
}

export interface FakeAuth {
  url: string;
  /** What the server does with a request. silent = it never answers. wrong key = it does not know our key. */
  mode: 'ok' | 'down' | 'silent' | 'error' | 'html' | 'wrong key';
  /** Requests by path. */
  requests: Record<string, number>;
  keys: JWK[];
  settings: {
    mailer_autoconfirm: boolean;
    phone_autoconfirm: boolean;
    external: { anonymous_users: boolean };
  };
  /** A user with everything confirmed, unless it says otherwise. Change the object to change the user. */
  addUser: (values?: Partial<FakeAuthUser>) => FakeAuthUser;
  /** From here on the provider refuses this user, while their tokens stay valid. */
  removeUser: (user: FakeAuthUser) => void;
  /** Of a new sign-in, which goes on until somebody ends all of this user at /logout. */
  claimsFor: (user: FakeAuthUser) => JWTPayload;
  sign: (claims: JWTPayload, header?: Record<string, unknown>, key?: CryptoKey) => Promise<string>;
  tokenFor: (user: FakeAuthUser) => Promise<string>;
  close: () => Promise<void>;
}

/** Answers like a Supabase Auth server, over HTTP and with really signed tokens. */
export async function startFakeAuth(): Promise<FakeAuth> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const users = new Map<string, FakeAuthUser>();
  /** Whose the sign-ins are that go on. */
  const sessions = new Map<unknown, string>();
  let count = 0;

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace('/auth/v1', '');
    auth.requests[path] = (auth.requests[path] ?? 0) + 1;
    const answer = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (auth.mode === 'down') return void req.socket.destroy();
    if (auth.mode === 'silent') return;
    if (auth.mode === 'error') return answer(500, { msg: 'broken' });
    if (auth.mode === 'html') return void res.writeHead(200).end('<html>');
    if (path === '/.well-known/jwks.json') return answer(200, { keys: auth.keys });
    if (auth.mode === 'wrong key') return answer(401, { message: 'Invalid API key' });
    if (path === '/settings') return answer(200, auth.settings);
    if (path !== '/user' && path !== '/logout') return answer(404, {});
    const payload = req.headers.authorization?.split('.')[1] ?? '';
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as JWTPayload;
    if ((claims.exp ?? 0) < Date.now() / 1_000) return answer(403, { error_code: 'bad_jwt' });
    const user = users.get(claims.sub ?? '');
    if (user === undefined) return answer(403, { error_code: 'user_not_found' });
    if (!sessions.has(claims['session_id'])) {
      return answer(403, { error_code: 'session_not_found' });
    }
    if (path === '/logout') {
      const isOthers =
        new URL(req.url ?? '/', 'http://localhost').searchParams.get('scope') === 'others';
      for (const [id, userId] of sessions) {
        if (userId === user.id && !(isOthers && id === claims['session_id'])) sessions.delete(id);
      }
      return void res.writeHead(204).end();
    }
    const date = '2026-01-02T03:04:05.678901Z';
    answer(200, {
      id: user.id,
      email: user.email ?? '',
      phone: user.phone?.slice(1) ?? '',
      ...(user.emailConfirmed ? { email_confirmed_at: date } : {}),
      ...(user.phoneConfirmed ? { phone_confirmed_at: date } : {}),
      user_metadata: { email_verified: true, phone_verified: true },
      identities: [
        { provider: 'email', identity_data: { email: user.email, email_verified: true } },
        ...(user.microsoft === null
          ? []
          : [
              { provider: 'azure', identity_data: { email: user.microsoft, email_verified: true } },
            ]),
      ],
      // As there: the field is missing for whoever has none.
      ...(user.factors.length > 0 && {
        factors: user.factors.map((status) => ({ id: randomUUID(), factor_type: 'totp', status })),
      }),
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const auth: FakeAuth = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth/v1`,
    mode: 'ok',
    requests: {},
    keys: [{ ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'ES256', use: 'sig' }],
    settings: {
      mailer_autoconfirm: false,
      phone_autoconfirm: false,
      external: { anonymous_users: false },
    },
    addUser: (values) => {
      count += 1;
      const user: FakeAuthUser = {
        id: randomUUID(),
        email: `person${count}@example.com`,
        emailConfirmed: true,
        phone: `+1555555${String(count).padStart(4, '0')}`,
        phoneConfirmed: true,
        hasSecondFactor: false,
        microsoft: null,
        factors: [],
        ...values,
      };
      users.set(user.id, user);
      return user;
    },
    removeUser: (user) => void users.delete(user.id),
    claimsFor: (user) => {
      const now = Math.floor(Date.now() / 1000);
      const sessionId = randomUUID();
      sessions.set(sessionId, user.id);
      return {
        iss: auth.url,
        aud: 'authenticated',
        sub: user.id,
        session_id: sessionId,
        role: 'authenticated',
        email: user.email ?? '',
        phone: user.phone?.slice(1) ?? '',
        is_anonymous: false,
        aal: user.hasSecondFactor ? 'aal2' : 'aal1',
        // Of every way that they have ever used, also in a token of another one.
        app_metadata: {
          provider: 'email',
          providers: ['email', ...(user.microsoft === null ? [] : ['azure'])],
        },
        amr: [
          { method: user.microsoft === null ? 'password' : 'oauth', timestamp: now },
          ...(user.hasSecondFactor ? [{ method: 'totp', timestamp: now }] : []),
        ],
        user_metadata: { email_verified: true, phone_verified: true, role: 'admin' },
        iat: now,
        exp: now + 3_600,
      };
    },
    sign: (claims, header, key) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'ES256', kid: 'key-1', typ: 'JWT', ...header })
        .sign(key ?? privateKey),
    tokenFor: (user) => auth.sign(auth.claimsFor(user)),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  return auth;
}
