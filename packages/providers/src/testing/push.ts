import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { PushAddress } from '../push.ts';

export interface FakePhone extends PushAddress {
  /**
   * What the service answers next. redirect = to another address of the same server. silent = it never answers.
   * endless = it takes the message, and its answer has no end.
   */
  answers: (number | 'redirect' | 'silent' | 'endless')[];
  /** What it could read, the first one first. */
  messages: unknown[];
  /** Of each request, also of those that were refused. */
  headers: IncomingHttpHeaders[];
}

export interface FakePushService {
  /** Its phones have an address that begins with this. */
  url: string;
  addPhone: (answers?: FakePhone['answers']) => FakePhone;
  /** So many requests from now on get a 503, whoever they are for. */
  failures: number;
  /** Requests to an address that no phone has. */
  strays: string[];
  close: () => Promise<void>;
}

/** Answers like the service of a browser, over HTTP, and reads the messages like the phones behind it. */
export async function startFakePushService(): Promise<FakePushService> {
  const phones = new Map<string, FakePhone & { read: (body: Buffer) => string }>();

  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.once('end', () => {
      const phone = phones.get(req.url ?? '');
      if (phone === undefined) {
        service.strays.push(req.url ?? '');
        return void res.writeHead(404).end();
      }
      phone.headers.push(req.headers);
      if (service.failures > 0) {
        service.failures -= 1;
        return void res.writeHead(503).end();
      }
      const answer = phone.answers.shift() ?? 201;
      if (answer === 'silent') return;
      if (answer === 'redirect') return void res.writeHead(307, { location: '/inside' }).end();
      const isTaken = answer === 'endless' || answer < 300;
      if (isTaken) phone.messages.push(JSON.parse(phone.read(Buffer.concat(parts))));
      if (answer === 'endless') return void res.writeHead(201).write('and so on');
      res.writeHead(answer).end(isTaken ? '' : 'for nobody to read');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const service: FakePushService = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    addPhone: (answers = []) => {
      const keys = createECDH('prime256v1');
      keys.generateKeys();
      const auth = randomBytes(16);
      const path = `/${randomUUID()}`;
      const phone = {
        endpoint: `${service.url}${path.slice(1)}`,
        p256dh: keys.getPublicKey('base64url'),
        auth: auth.toString('base64url'),
        answers,
        messages: [],
        headers: [],
        read: (body: Buffer) => decryptPush(body, keys, auth),
      };
      phones.set(path, phone);
      return phone;
    },
    failures: 0,
    strays: [],
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  return service;
}

/** What a browser does with a message (RFC 8291). */
function decryptPush(body: Buffer, keys: ReturnType<typeof createECDH>, auth: Buffer): string {
  const [salt, sender, sealed] = [body.subarray(0, 16), body.subarray(21, 86), body.subarray(86)];
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), sender]);
  const secret = Buffer.from(hkdfSync('sha256', keys.computeSecret(sender), auth, info, 32));
  const derive = (name: string, length: number) =>
    Buffer.from(hkdfSync('sha256', secret, salt, `Content-Encoding: ${name}\0`, length));
  const cipher = createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  cipher.setAuthTag(sealed.subarray(-16));
  const text = Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]);
  if (text.at(-1) !== 2) throw new Error('The end of the message is missing');
  return text.toString('utf8', 0, text.length - 1);
}
