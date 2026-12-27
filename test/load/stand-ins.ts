import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { deserialize, serialize } from 'node:v8';

import { businessConfig } from '@app/config';
import {
  type PaymentProvider,
  PHOTO_TYPES,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '@app/providers';
import { createFakePayments, type FakePayments } from '@app/providers/testing';

// For processes of their own. Each of these servers runs in the process of the test, and all of them ask it.

async function listen(answer: (req: IncomingMessage, body: Buffer) => Promise<Buffer | string>) {
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      answer(req, Buffer.concat(parts)).then(
        (body) => res.end(body),
        () => req.socket.destroy(),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Stripe for several processes. It takes as long as the real one, unless `wait` says something else. */
export function serveStripe(
  { provider }: FakePayments,
  wait: (name: string) => Promise<unknown> = () => sleep(150 + Math.random() * 300),
) {
  return listen(async (_req, body) => {
    const { name, args } = deserialize(body) as { name: string; args: unknown[] };
    const work: unknown = Reflect.get(provider, name);
    if (typeof work !== 'function') throw new Error(`Stripe cannot do ${name}`);
    try {
      const result: unknown = await Reflect.apply(work, provider, args);
      await wait(name);
      return serialize({ result });
    } catch (error) {
      if (error instanceof ProviderRefusedError) return serialize({ refused: error.code });
      throw error;
    }
  });
}

/** What another process uses to ask it. */
export function askStripe(url: string): PaymentProvider {
  return new Proxy(createFakePayments().provider, {
    get(local, name) {
      const own: unknown = Reflect.get(local, name);
      if (typeof own !== 'function' || name === 'readEvent') return own; // needs no request
      return async (...args: unknown[]) => {
        let answer: { result?: unknown; refused?: string };
        try {
          const signal = AbortSignal.timeout(8_000);
          const body = new Uint8Array(serialize({ name, args }));
          const response = await fetch(url, { method: 'POST', body, signal });
          answer = deserialize(Buffer.from(await response.arrayBuffer())) as typeof answer;
        } catch (error) {
          throw new ProviderUnavailableError('Stripe', error);
        }
        if (answer.refused !== undefined) throw new ProviderRefusedError('Stripe', answer.refused);
        return answer.result;
      };
    },
  });
}

/** Every photo has its files, and nobody ever opens one. The links are as long as those of Supabase. */
export function serveStorage() {
  const bucket = {
    public: false,
    file_size_limit: businessConfig.photos.uploadBytes,
    allowed_mime_types: PHOTO_TYPES,
  };
  return listen(async ({ url = '' }, body) => {
    if (url.startsWith('/bucket/')) return JSON.stringify(bucket);
    if (!url.startsWith('/object/sign/')) return '[]';
    await sleep(50);
    const { paths } = JSON.parse(body.toString()) as { paths: string[] };
    const token = 'x'.repeat(180);
    return JSON.stringify(
      paths.map((path) => ({ path, signedURL: `/object/sign/photos/${path}?token=${token}` })),
    );
  });
}
