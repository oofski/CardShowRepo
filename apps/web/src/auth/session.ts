import { asTester, endTesting, testing } from '../world.ts';

/** The sign-in of this phone. All tabs share it, and one of them renews it for all. */
export interface Session {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970 by the clock of this phone, which may be wrong. */
  renewAt: number;
  endsAt: number;
  userId: string;
}

const KEY = 'session';
const LOCK = 'session';
const ROOM = 'room';
/** A tab that the phone has frozen can hold the lock for as long as it likes. */
const LONGEST_LOCK = 20_000;
/** Only these end a sign-in. No connection, too many people or a broken server never do. */
const OVER = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
  'user_banned',
]);

/** `code` is one of Supabase Auth. status 0 = no answer. */
export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly waitMs: number | undefined;

  constructor(status: number, code: string, waitMs?: number) {
    super(code);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
    this.waitMs = waitMs;
  }
}

/** Where a code goes. */
export type Contact = { email: string } | { phone: string };

interface AuthAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id: string };
  error_code?: string;
}

export interface AuthOptions {
  url: string;
  /** Empty on a developer's machine, where the server does not let a page send it. */
  key: string;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now?: () => number;
}

/** With their own token a test person would change the sign-in of the real admin. */
function checkIsOneself(): void {
  if (testing() !== undefined) throw new Error('Not while testing');
}

export function createAuth({ url, key, storage, now = Date.now }: AuthOptions) {
  // Not before somebody asks: the web server, which draws the empty page, has none.
  const store = () => storage ?? localStorage;
  const listeners = new Set<() => void>();
  let text: string | null = null;
  let session: Session | undefined;
  /** After a renewal that did not work: how long we leave the server alone, and why. */
  let pause: { since: number; until: number; error: AuthError } | undefined;

  function read(): Session | undefined {
    const found = store().getItem(KEY);
    if (found !== text) {
      text = found;
      session = found === null ? undefined : asTester(JSON.parse(found) as Session); // only write() writes it
    }
    return session;
  }

  function write(next: Session | undefined): void {
    if (next === undefined) store().removeItem(KEY);
    else store().setItem(KEY, JSON.stringify(next));
    for (const listener of listeners) listener();
  }

  /** Asks Supabase Auth. `body` and the answer hold codes and tokens: never log them. */
  async function ask(...what: Parameters<typeof send>): Promise<unknown> {
    checkIsOneself();
    return send(...what);
  }

  /** While testing it is only for the renewal of the sign-in. */
  async function send(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    { body, token }: { body?: object; token?: string | undefined } = {},
  ): Promise<unknown> {
    const response = await fetch(url + path, {
      method,
      headers: {
        ...(key !== '' && { apikey: key }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new AuthError(0, 'offline');
    });
    const { ok, status } = response;
    const answer: unknown = await response.json().catch(() => undefined);
    const isTheirs = answer !== undefined || status === 204; // and not the page of a hotel, for example
    if (ok && isTheirs) return answer;
    const seconds = Number(response.headers.get('retry-after'));
    throw new AuthError(
      ok ? 503 : status,
      (answer as AuthAnswer | undefined)?.error_code ?? 'unknown',
      seconds > 0 ? seconds * 1_000 : undefined,
    );
  }

  function readTokens(answer: unknown): Session | undefined {
    const { access_token, refresh_token, expires_in, user } = (answer ?? {}) as AuthAnswer;
    if (!access_token || !refresh_token || !expires_in || !user) return undefined;
    const life = expires_in * 1_000;
    return {
      accessToken: access_token,
      refreshToken: refresh_token,
      renewAt: now() + life / 2,
      endsAt: now() + life,
      userId: user.id,
    };
  }

  /** Only when it did not work lately: each try can last until its time is over. */
  function checkPause(): void {
    if (pause === undefined || now() >= pause.until || now() < pause.since) return;
    const { status, code } = pause.error;
    throw new AuthError(status, code, pause.until - now());
  }

  async function renewNow(old: Session): Promise<void> {
    const current = read();
    // Another tab was first, or somebody has signed out.
    if (current === undefined || current.accessToken !== old.accessToken) return;
    checkPause();
    const isStillIn = () => read()?.refreshToken === current.refreshToken;
    try {
      const body = { refresh_token: current.refreshToken };
      const next = readTokens(await send('POST', '/token?grant_type=refresh_token', { body }));
      if (next === undefined) throw new AuthError(503, 'unknown');
      pause = undefined;
      if (isStillIn()) write(next);
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (OVER.has(error.code)) {
        if (isStillIn()) write(undefined);
        return;
      }
      const wait = error.waitMs ?? (error.status === 0 ? 5_000 : 30_000 + Math.random() * 60_000);
      pause = { since: now(), until: now() + wait, error };
      throw error;
    }
  }

  /** One tab at a time. The others then find the new one in the storage. */
  async function renew(old: Session): Promise<void> {
    let hasLock = false;
    const signal = AbortSignal.timeout(LONGEST_LOCK);
    try {
      await navigator.locks.request(LOCK, { signal }, () => {
        hasLock = true;
        return renewNow(old);
      });
    } catch (error) {
      if (hasLock) throw error;
      await renewNow(old); // the server allows a second one
    }
  }

  /**
   * A token to send, or nothing when nobody is signed in. `refused`: the API did not take this one. isOver: because the
   * person has ended this sign-in.
   */
  async function token(refused?: string, isOver = false): Promise<string | undefined> {
    const current = read();
    if (current === undefined) return undefined;
    if (current.accessToken === refused) {
      if (isOver) write(undefined);
      else await renew(current);
    } else if (now() >= current.renewAt) {
      const renewed = renew(current).catch(() => {});
      // The old one works for the second half of its life. When that is over and there is no new one, it still goes
      // out: public pages do not need a good one, and the clock of this phone may be wrong.
      if (now() > current.endsAt - 30_000) await renewed;
    }
    return read()?.accessToken;
  }

  /** A code is good once. So nobody uses it up on a phone that is too full to keep the sign-in. */
  function checkRoom(): void {
    try {
      store().setItem(ROOM, ' '.repeat(5_000));
      store().removeItem(ROOM);
    } catch {
      throw new AuthError(0, 'no_room');
    }
  }

  /** For answers of Supabase Auth that bring a new sign-in. */
  function take(answer: unknown): void {
    checkIsOneself();
    const next = readTokens(answer);
    if (next === undefined) throw new AuthError(503, 'unknown');
    write(next);
  }

  function subscribe(listener: () => void): () => void {
    const onStorage = ({ key: changed }: StorageEvent) => {
      if (changed === KEY || changed === 'testing' || changed === null) listener();
    };
    listeners.add(listener);
    addEventListener('storage', onStorage);
    // A page that Safari has kept for the way back, or that the phone has put to sleep, has not heard of the other tabs.
    addEventListener('pageshow', listener);
    addEventListener('visibilitychange', listener);
    return () => {
      listeners.delete(listener);
      removeEventListener('storage', onStorage);
      removeEventListener('pageshow', listener);
      removeEventListener('visibilitychange', listener);
    };
  }

  return {
    read,
    token,
    ask,
    take,
    subscribe,

    /** Sends a code, to somebody new as well as to somebody we know. */
    async sendCode(to: Contact, captchaToken?: string): Promise<void> {
      const proof = captchaToken !== undefined && {
        gotrue_meta_security: { captcha_token: captchaToken },
      };
      await ask('POST', '/otp', { body: { ...to, create_user: true, ...proof } });
    },

    /** Signs in with the code. */
    async confirmCode(to: Contact, code: string): Promise<void> {
      checkRoom();
      const type = 'email' in to ? 'email' : 'sms';
      take(await ask('POST', '/verify', { body: { ...to, type, token: code } }));
    },

    /** Sends a code to the second contact, a phone number for whoever came with an email address. */
    async addContact(to: Contact): Promise<void> {
      await ask('PUT', '/user', { body: to, token: await token() });
    },

    /** Load GET /me after it: only then the API knows. */
    async confirmContact(to: Contact, code: string): Promise<void> {
      checkRoom();
      const type = 'email' in to ? 'email_change' : 'phone_change';
      take(await ask('POST', '/verify', { body: { ...to, type, token: code } }));
    },

    /** Tells the server. This phone forgets the sign-in with forget(), also when the server did not hear of it. */
    async endSession(): Promise<void> {
      const end = (bearer: string) => ask('POST', '/logout?scope=local', { token: bearer });
      const current = read()?.accessToken;
      if (current === undefined) return;
      try {
        await end(current);
      } catch (error) {
        if (!(error instanceof AuthError) || error.status === 0 || error.status >= 429) throw error;
        // It is too old. Only a good one can end the sign-in.
        const next = await token(current);
        if (next !== undefined) await end(next);
      }
    },
    /** While testing it ends that. The own sign-in stays. */
    forget: () => (testing() === undefined ? write(undefined) : endTesting('/admin')),
  };
}

export type Auth = ReturnType<typeof createAuth>;

/** Who is signed in on this phone. For what is kept under their name. While testing it is the test person. */
export function signedInId(): string | undefined {
  const found = localStorage.getItem(KEY);
  return found === null ? undefined : asTester(JSON.parse(found) as Session)?.userId;
}
