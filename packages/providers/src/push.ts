import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';

import { ProviderRefusedError, ProviderUnavailableError } from './errors.ts';
import type { PushNotifier } from './notifier.ts';

/** Where the browser of a phone gets messages. It is a secret: whoever has it can write to the phone. */
export interface PushAddress {
  endpoint: string;
  /** The keys of the phone, both as base64url. */
  p256dh: string;
  auth: string;
}

// Google, Mozilla, Apple and Microsoft. The address comes from a stranger, so nothing else is ever called. Only these
// four can point their names somewhere else, and no other machine has a certificate for them.
const HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const DOMAINS = ['.push.apple.com', '.notify.windows.com'];
const LONGEST_ADDRESS = 1_000;

export function isPushAddress(text: string): boolean {
  if (text.length > LONGEST_ADDRESS || !URL.canParse(text)) return false;
  const { protocol, hostname, port, username, password, hash } = new URL(text);
  return (
    protocol === 'https:' &&
    `${port}${username}${password}${hash}` === '' &&
    (HOSTS.has(hostname) || DOMAINS.some((domain) => hostname.endsWith(domain)))
  );
}

/** What the app needs to ask a browser for an address. privateKey: 32 bytes as base64url. */
export function publicPushKey(privateKey: string): string {
  const keys = createECDH('prime256v1');
  keys.setPrivateKey(privateKey, 'base64url');
  return keys.getPublicKey('base64url');
}

/** RFC 8291: only the phone can read the text, and not the service that carries it. A test gives salt and keys. */
export function encryptPush(
  to: Pick<PushAddress, 'p256dh' | 'auth'>,
  text: string,
  salt = randomBytes(16),
  keys = makeKeys(),
): Buffer<ArrayBuffer> {
  const phone = Buffer.from(to.p256dh, 'base64url');
  const own = keys.getPublicKey();
  const derive = (secret: Uint8Array, salted: Uint8Array, info: Uint8Array, length: number) =>
    Buffer.from(hkdfSync('sha256', secret, salted, info, length));
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone, own]);
  const secret = derive(keys.computeSecret(phone), Buffer.from(to.auth, 'base64url'), info, 32);
  const key = derive(secret, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(secret, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const sizes = Buffer.alloc(5);
  sizes.writeUInt32BE(4_096); // of a record, and there is only one
  sizes.writeUInt8(own.length, 4);
  const parts = [cipher.update(`${text}\x02`), cipher.final(), cipher.getAuthTag()];
  return Buffer.concat([salt, sizes, own, ...parts]);
}

function makeKeys() {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  return keys;
}

/** RFC 8292: says to a service who we are. Nobody needs an account for it. */
function createSigner(privateKey: string, contact: string) {
  const publicKey = publicPushKey(privateKey);
  const point = Buffer.from(publicKey, 'base64url');
  const [x, y] = [point.toString('base64url', 1, 33), point.toString('base64url', 33)];
  const key = createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', d: privateKey, x, y },
  });
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  return (origin: string, hours: number): string => {
    const exp = Math.floor(Date.now() / 1_000) + hours * 3_600;
    const claims = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({ aud: origin, exp, sub: contact })}`;
    const signature = sign('sha256', Buffer.from(claims), { key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${claims}.${signature.toString('base64url')}, k=${publicKey}`;
  };
}

/** So many failures in a row, and nobody waits for this service for a while. */
const MOST_FAILURES = 10;
const PAUSE_MS = 60_000;
/** Apple wants the same signature for at least an hour, and no service takes one that is valid for more than a day. */
const SIGNED_HOURS = 12;
const USED_MS = 6 * 3_600_000;

interface Service {
  authorization: string;
  until: number;
  failures: number;
  awayUntil: number;
}

export interface PushOptions {
  privateKey: string;
  /** The web app. A message opens a page there, and the services want to know whom they could ask. */
  appUrl: string;
  timeoutMs: number;
  /** Only a test lets it call its own stand-in. */
  isAllowed?: (endpoint: string) => boolean;
}

/**
 * Sends news to phones over the services of their browsers. It costs nothing. Refusals: gone (this phone does not get
 * messages any more), away (the service has failed so often that we ask again later), and http_ with a status.
 */
export function createPush(options: PushOptions): PushNotifier {
  const { privateKey, appUrl, timeoutMs, isAllowed = isPushAddress } = options;
  const signFor = createSigner(privateKey, appUrl);
  const services = new Map<string, Service>();
  const refused = (code: string) => new ProviderRefusedError('push', code);

  function serviceOf(endpoint: string): Service {
    const { origin } = new URL(endpoint);
    const now = Date.now();
    const known = services.get(origin);
    if (known !== undefined && known.until > now) return known;
    for (const [name, { until }] of services) if (until <= now) services.delete(name);
    const authorization = signFor(origin, SIGNED_HOURS);
    const service = { authorization, until: now + USED_MS, failures: 0, awayUntil: 0 };
    services.set(origin, service);
    return service;
  }

  function encryptFor(to: PushAddress, message: object): Buffer<ArrayBuffer> {
    try {
      return encryptPush(to, JSON.stringify(message));
    } catch {
      throw refused('gone'); // no phone has such keys
    }
  }

  return {
    channel: 'push',
    async send({ to, text, path, validMinutes }) {
      if (!isAllowed(to.endpoint)) throw refused('gone');
      const service = serviceOf(to.endpoint);
      if (service.awayUntil > Date.now()) throw refused('away');
      // Safari shows a message of this form by itself, also when our service worker is broken. In other browsers the
      // service worker does it. With the same tag and topic the last message replaces the one before.
      const notification = { title: text, navigate: `${appUrl}${path}`, tag: 'news' };
      const body = encryptFor(to, { web_push: 8030, notification });
      let status: number;
      try {
        const answer = await fetch(to.endpoint, {
          method: 'POST',
          redirect: 'error', // it could lead to a machine of ours
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            authorization: service.authorization,
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: String(validMinutes * 60),
            topic: 'news',
            urgency: 'high',
          },
          body,
        });
        await answer.body?.cancel(); // nobody reads it, however long it is
        ({ status } = answer);
        if (status === 429 || status >= 500) throw new Error(`HTTP ${status}`);
      } catch (error) {
        service.failures += 1;
        if (service.failures >= MOST_FAILURES) service.awayUntil = Date.now() + PAUSE_MS;
        throw new ProviderUnavailableError('push', error);
      }
      service.failures = 0;
      if (status === 404 || status === 410) throw refused('gone');
      if (status >= 300) throw refused(`http_${status}`);
    },
  };
}
