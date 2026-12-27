/** The sign-in of this phone. All tabs share it, and one of them renews it for all. */
export interface Session {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970, by the clock of this phone. */
  renewAt: number;
  endsAt: number;
  userId: string;
}

const KEY = 'session';
const LOCK = 'session';
const FAILED_FOR_GOOD = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
  'user_banned',
]);

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number | undefined;
  constructor(status: number, code: string, retryAfter?: number) {
    super(code);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

interface AuthAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id: string };
  error_code?: string;
}

export function createAuth({
  url,
  key,
  storage = localStorage,
  now = Date.now,
}: {
  url: string;
  key: string;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now?: () => number;
}) {
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((listener) => listener());
  let text: string | null | undefined;
  let session: Session | undefined;

  function read(): Session | undefined {
    const found = storage.getItem(KEY);
    if (found !== text) {
      text = found;
      session = found === null ? undefined : (JSON.parse(found) as Session);
    }
    return session;
  }
  function write(next: Session | undefined): void {
    if (next === undefined) storage.removeItem(KEY);
    else storage.setItem(KEY, JSON.stringify(next));
    tell();
  }

  async function ask(
    method: string,
    path: string,
    body?: object,
    token?: string,
  ): Promise<AuthAnswer> {
    const response = await fetch(url + path, {
      method,
      headers: {
        ...(key !== '' && { apikey: key }),
        'content-type': 'application/json',
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const answer = (await response.json().catch(() => ({}))) as AuthAnswer;
    if (response.ok) return answer;
    throw new AuthError(
      response.status,
      answer.error_code ?? 'unknown',
      Number(response.headers.get('retry-after')) || undefined,
    );
  }

  function take({ access_token, refresh_token, expires_in, user }: AuthAnswer): void {
    if (
      access_token === undefined ||
      refresh_token === undefined ||
      expires_in === undefined ||
      user === undefined
    )
      return;
    const life = expires_in * 1_000;
    write({
      accessToken: access_token,
      refreshToken: refresh_token,
      renewAt: now() + life / 2,
      endsAt: now() + life,
      userId: user.id,
    });
  }

  /** One tab at a time. The others then find the new one in the storage. */
  const renew = (old: Session) =>
    navigator.locks.request(LOCK, async () => {
      const current = read();
      if (current === undefined || current.accessToken !== old.accessToken) return;
      try {
        take(
          await ask('POST', '/token?grant_type=refresh_token', {
            refresh_token: current.refreshToken,
          }),
        );
      } catch (error) {
        if (error instanceof AuthError && FAILED_FOR_GOOD.has(error.code)) write(undefined);
        else throw error;
      }
    });

  return {
    read,
    subscribe(listener: () => void) {
      const onStorage = (event: StorageEvent) => event.key === KEY && listener();
      listeners.add(listener);
      addEventListener('storage', onStorage);
      return () => {
        listeners.delete(listener);
        removeEventListener('storage', onStorage);
      };
    },
    /** A token that works, or nothing when nobody is signed in. `refused`: the API did not take this one. */
    async token(refused?: string): Promise<string | undefined> {
      const current = read();
      if (current === undefined) return undefined;
      const isRefused = current.accessToken === refused;
      if (!isRefused && now() < current.renewAt) return current.accessToken;
      const renewed = renew(current);
      if (isRefused || now() > current.endsAt - 30_000) await renewed;
      else renewed.catch(() => {}); // the old one still works for half an hour
      return read()?.accessToken;
    },
    signUp: async (email: string, password: string) =>
      take(await ask('POST', '/signup', { email, password })),
    signIn: async (email: string, password: string) =>
      take(await ask('POST', '/token?grant_type=password', { email, password })),
    sendCode: async (to: { email: string } | { phone: string }) =>
      ask('POST', '/otp', { ...to, create_user: true }),
    confirm: async (
      what:
        | { type: 'signup' | 'recovery' | 'email' | 'email_change'; email: string; token: string }
        | { type: 'sms' | 'phone_change'; phone: string; token: string },
    ) => take(await ask('POST', '/verify', what)),
    async signOut(scope: 'local' | 'global' = 'local') {
      const current = read();
      write(undefined);
      if (current !== undefined)
        await ask('POST', `/logout?scope=${scope}`, {}, current.accessToken).catch(() => {});
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
