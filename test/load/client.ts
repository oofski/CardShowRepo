import { Agent, request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import type { SignedEvent } from '@app/providers/testing';

export interface Sample {
  /** GET /listings/:id */
  route: string;
  ms: number;
  /** 0 = no answer. */
  status: number;
  code: string | undefined;
}
export interface Answer<T> {
  /** Not there for a refusal. */
  body: T | undefined;
  status: number;
  code: string | undefined;
}
interface Outgoing {
  method: 'GET' | 'POST';
  path: string;
  headers: Record<string, string>;
  payload?: Buffer | undefined;
  /** When it had to be sent. A slow server cannot hide behind the requests that it has held up. */
  due?: number | undefined;
}

export interface Client {
  samples: Sample[];
  /** What never got through. */
  lost: string[];
  call: <T>(
    who: string | undefined,
    method: Outgoing['method'],
    path: string,
    body?: Record<string, unknown>,
    due?: number,
  ) => Promise<Answer<T>>;
  /** As Stripe does it. */
  deliver: (event: SignedEvent) => Promise<Answer<unknown>>;
  close: () => void;
}

/** As the app: a sale or an offer that got no answer, or a 503, is sent again as it was. */
const TRIES = 5;

export function createClient(
  /** Of the APIs that run. It can change. */
  ports: readonly number[],
  networks: number,
  tokenOf: (userId: string) => Promise<string>,
): Client {
  const agent = new Agent({ keepAlive: true });
  const [samples, lost]: [Sample[], string[]] = [[], []];
  let turn = 0;

  function send({ method, path, headers, payload }: Outgoing) {
    turn += 1;
    const { promise, resolve } = Promise.withResolvers<{
      status: number;
      retryAfter: number;
      text: string;
    }>();
    const fail = () => resolve({ status: 0, retryAfter: 0, text: '' });
    const outgoing = request(
      {
        agent,
        host: '127.0.0.1',
        port: ports[turn % ports.length],
        method,
        path: `/v1${path}`,
        headers: {
          ...headers,
          'accept-encoding': 'gzip', // as every phone
          'x-forwarded-for': `203.0.113.${1 + (turn % networks)}`, // kept free for examples
          ...(payload && { 'content-type': 'application/json', 'content-length': payload.length }),
        },
        timeout: 35_000, // longer than the API lets anything take
      },
      (incoming) => {
        const parts: Buffer[] = [];
        incoming.on('data', (part: Buffer) => parts.push(part));
        incoming.on('error', fail);
        incoming.on('end', () => {
          const { statusCode = 0, headers: answered } = incoming;
          const body = Buffer.concat(parts);
          const isPacked = answered['content-encoding'] === 'gzip';
          resolve({
            status: statusCode,
            retryAfter: Number(answered['retry-after'] ?? 0),
            text: (isPacked ? gunzipSync(body) : body).toString(),
          });
        });
      },
    );
    outgoing.on('timeout', () => outgoing.destroy());
    outgoing.on('error', fail);
    outgoing.end(payload);
    return promise;
  }

  async function ask<T>(outgoing: Outgoing): Promise<Answer<T>> {
    const { method, path } = outgoing;
    const route = `${method} ${path.replaceAll(/[\da-f-]{36}/g, ':id').replace(/\?(\w+).*/, '?$1')}`;
    let since = outgoing.due ?? performance.now();
    for (let tries = 1; ; tries += 1) {
      const { status, retryAfter, text } = await send(outgoing);
      const answer = (text === '' ? undefined : JSON.parse(text)) as
        | (T & { error?: { code: string } })
        | undefined;
      const code = answer?.error?.code;
      samples.push({ route, ms: performance.now() - since, status, code });
      const isAnswered = status !== 0 && (status !== 503 || method === 'GET');
      if (!isAnswered && tries === TRIES) lost.push(route);
      if (isAnswered || tries === TRIES) {
        return { body: status !== 0 && status < 300 ? answer : undefined, status, code };
      }
      await sleep(retryAfter * 1_000 || 100);
      since = performance.now();
    }
  }

  return {
    samples,
    lost,
    call: async (who, method, path, body, due) =>
      ask({
        method,
        path,
        headers: who === undefined ? {} : { authorization: `Bearer ${await tokenOf(who)}` },
        payload: body && Buffer.from(JSON.stringify(body)),
        due,
      }),
    deliver: ({ body, signature }) =>
      ask({
        method: 'POST',
        path: '/webhooks/stripe',
        headers: { 'stripe-signature': signature },
        payload: body,
      }),
    close: () => agent.destroy(),
  };
}
