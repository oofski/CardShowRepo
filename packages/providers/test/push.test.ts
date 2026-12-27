import { spawnSync } from 'node:child_process';
import { createECDH, createPublicKey, verify } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPush,
  isPushAddress,
  ProviderRefusedError,
  ProviderUnavailableError,
  publicPushKey,
  type PushOptions,
} from '../src/index.ts';
import { encryptPush } from '../src/push.ts';
import {
  type FakePhone,
  type FakePushService,
  startFakePushService,
} from '../src/testing/index.ts';

const bytes = (text: string) => Buffer.from(text, 'base64url');

/** The example of RFC 8291, section 5 and appendix A. */
const EXAMPLE = {
  text: 'When I grow up, I want to be a watermelon',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  publicKey:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  phone: {
    p256dh:
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  },
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_' +
    'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('the encryption', () => {
  it('gives the example of its standard, byte for byte', () => {
    const keys = createECDH('prime256v1');
    keys.setPrivateKey(bytes(EXAMPLE.privateKey));
    const body = encryptPush(EXAMPLE.phone, EXAMPLE.text, bytes(EXAMPLE.salt), keys);
    expect(body.toString('base64url')).toBe(EXAMPLE.body);
    expect(publicPushKey(EXAMPLE.privateKey)).toBe(EXAMPLE.publicKey);
  });

  it('is different each time', () => {
    const bodies = [1, 2, 3].map(() => encryptPush(EXAMPLE.phone, 'x').toString('hex'));
    expect(new Set(bodies).size).toBe(3);
  });
});

it.each([
  ['https://fcm.googleapis.com/fcm/send/abc', true],
  ['https://fcm.googleapis.com/wp/abc', true],
  ['https://web.push.apple.com/QGu', true],
  ['https://wns2-by3p.notify.windows.com/w/?token=x', true],
  ['https://updates.push.services.mozilla.com/wpush/v2/x', true],
  ['https://FCM.googleapis.com:443/x', true],
  ['http://fcm.googleapis.com/x', false],
  ['https://fcm.googleapis.com:8443/x', false],
  ['https://fcm.googleapis.com@127.0.0.1/', false],
  ['https://me:x@fcm.googleapis.com/', false],
  ['https://fcm.googleapis.com\\@127.0.0.1/', true], // a browser and fetch() read a slash there
  ['https://fcm.googleapis.com.evil.example/x', false],
  ['https://fcm.googleapis.com./x', false],
  ['https://evilfcm.googleapis.com/x', false],
  ['https://evilpush.apple.com/', false],
  ['https://push.apple.com/', false],
  ['https://127.0.0.1/', false],
  ['https://[::1]/', false],
  ['https://2130706433/', false],
  ['https://169.254.169.254/latest', false],
  ['https://fcm.googleapis.com/x#y', false],
  [`https://fcm.googleapis.com/${'x'.repeat(1_000)}`, false],
  ['file:///etc/passwd', false],
  ['x', false],
])('takes %s as the address of a phone: %s', (address, isOne) => {
  expect(isPushAddress(address)).toBe(isOne);
});

it('npm run push:key makes another key each time, and all of them are whole', () => {
  const script = fileURLToPath(new URL('../scripts/push-key.ts', import.meta.url));
  const lines = [1, 2].map(
    () => spawnSync(process.execPath, [script], { encoding: 'utf8' }).stdout,
  );
  expect(new Set(lines).size).toBe(2);
  for (const line of lines) {
    const [, key = ''] = /^PUSH_PRIVATE_KEY=([\w-]{43})\n$/.exec(line) ?? [];
    expect(publicPushKey(key)).toMatch(/^[\w-]{87}$/);
  }
});

describe('sending', () => {
  let service: FakePushService;
  beforeEach(async () => {
    service = await startFakePushService();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await service.close();
  });

  const start = (more: Partial<PushOptions> = {}) =>
    createPush({
      privateKey: EXAMPLE.privateKey,
      appUrl: 'https://app.example.com',
      timeoutMs: 30_000,
      isAllowed: (endpoint) => endpoint.startsWith(service.url),
      ...more,
    });
  type Push = ReturnType<typeof start>;
  const send = (push: Push, to: FakePhone) =>
    push.send({ key: 'k', to, text: 'You have a new offer', path: '/news', validMinutes: 60 });
  const OUTAGE = 'unavailable';
  /** The code of a refusal, or another failure. */
  const outcome = (push: Push, to: FakePhone) =>
    send(push, to).then(
      () => 'sent',
      (error: unknown) => {
        if (error instanceof ProviderRefusedError) return error.code;
        if (error instanceof ProviderUnavailableError) return OUTAGE;
        throw error;
      },
    );

  it('gives the phone a message that Safari shows by itself, and says who we are', async () => {
    const phone = service.addPhone();
    await send(start(), phone);
    expect(phone.messages).toEqual([
      {
        web_push: 8030,
        notification: {
          title: 'You have a new offer',
          navigate: 'https://app.example.com/news',
          tag: 'news',
        },
      },
    ]);
    const [{ authorization = '', ...headers } = {}] = phone.headers;
    expect(headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      ttl: '3600',
      topic: 'news',
      urgency: 'high',
    });
    const [, token = '', key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(authorization) ?? [];
    expect(key).toBe(EXAMPLE.publicKey);
    const [head = '', claims = '', signature = ''] = token.split('.');
    const point = bytes(EXAMPLE.publicKey);
    const [x, y] = [point.toString('base64url', 1, 33), point.toString('base64url', 33)];
    const publicKey = createPublicKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x, y },
    });
    const options = { key: publicKey, dsaEncoding: 'ieee-p1363' } as const;
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), options, bytes(signature))).toBe(
      true,
    );
    expect(JSON.parse(bytes(head).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    const { exp, ...others } = JSON.parse(bytes(claims).toString()) as Record<string, unknown>;
    expect(others).toEqual({ aud: new URL(service.url).origin, sub: 'https://app.example.com' });
    const hours = (Number(exp) - Date.now() / 1_000) / 3_600;
    expect(hours).toBeGreaterThan(11);
    expect(hours).toBeLessThan(24); // the services refuse more
  });

  it('signs once for all phones of a service, and again before the signature is too old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const push = start();
    const phone = service.addPhone();
    const signatures = () => new Set(phone.headers.map(({ authorization }) => authorization));
    await Promise.all(Array.from({ length: 5 }, () => send(push, phone)));
    vi.advanceTimersByTime(3_600_000);
    await send(push, phone);
    expect(signatures().size).toBe(1);
    vi.advanceTimersByTime(6 * 3_600_000);
    await send(push, phone);
    expect(signatures().size).toBe(2);
  });

  it('tells a phone that is gone from a mistake of ours and from an outage', async () => {
    const push = start();
    const phone = service.addPhone([404, 410, 400, 403, 413, 429, 500, 503, 'redirect']);
    const outcomes: string[] = [];
    for (let count = 0; count < 10; count += 1) outcomes.push(await outcome(push, phone));
    expect(outcomes).toEqual([
      'gone',
      'gone',
      'http_400',
      'http_403',
      'http_413',
      OUTAGE,
      OUTAGE,
      OUTAGE,
      OUTAGE,
      'sent',
    ]);
    expect(service.strays).toEqual([]); // nobody went where the redirect leads
  });

  it('calls no other address, and takes nonsense for a phone that is gone', async () => {
    const phone = service.addPhone();
    expect(await outcome(start({ isAllowed: isPushAddress }), phone)).toBe('gone');
    for (const p256dh of ['', phone.auth, `B${'A'.repeat(86)}`]) {
      expect(await outcome(start(), { ...phone, p256dh })).toBe('gone');
    }
    expect(phone.headers).toEqual([]);
  });

  it('does not wait for a service that says nothing', async () => {
    const phone = service.addPhone(['silent']);
    expect(await outcome(start({ timeoutMs: 50 }), phone)).toBe(OUTAGE);
  });

  it('leaves a service alone for a minute after ten failures in a row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const push = start();
    const failures = Array.from({ length: 9 }, () => 503);
    // The answer in between counts, also when it is a no.
    const phone = service.addPhone([...failures, 410, ...failures, 503, 503]);
    const ask = async (count: number) => {
      const outcomes: string[] = [];
      for (let asked = 0; asked < count; asked += 1) outcomes.push(await outcome(push, phone));
      return outcomes;
    };
    expect(new Set(await ask(20))).toEqual(new Set([OUTAGE, 'gone']));
    expect(await ask(3)).toEqual(['away', 'away', 'away']);
    vi.advanceTimersByTime(60_000);
    expect(await ask(2)).toEqual([OUTAGE, 'away']); // one try is enough now
    vi.advanceTimersByTime(60_000);
    expect(await ask(2)).toEqual(['sent', 'sent']);
    expect(phone.headers).toHaveLength(23);

    const other = await startFakePushService();
    const both = start({ isAllowed: () => true });
    const down = service.addPhone(Array.from({ length: 10 }, () => 503));
    for (let count = 0; count < 11; count += 1) await outcome(both, down);
    expect([await outcome(both, down), await outcome(both, other.addPhone())]).toEqual([
      'away',
      'sent',
    ]);
    await other.close();
  });

  it('says nothing private in an error', async () => {
    const phone = service.addPhone([403, 503, 'redirect']);
    const push = start();
    for (let count = 0; count < 3; count += 1) {
      const error = await send(push, phone).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      );
      const said = `${error?.message} ${JSON.stringify(error)}`;
      for (const secret of [phone.endpoint, phone.auth, EXAMPLE.privateKey, 'new offer']) {
        expect(said).not.toContain(secret);
      }
    }
  });
});
