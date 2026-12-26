import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { createStripePayments, type StripePaymentsOptions } from '../src/index.ts';
// From github.com/stripe/openapi, openapi/fixtures3.json, 2026-09-30.
import fixtures from './stripe-fixtures.json' with { type: 'json' };

export const KEY = 'sk_test_topsecret';
export const WEBHOOK_SECRET = 'whsec_topsecret';
export const PLANS = {
  seller: { monthlyPriceCents: 3_000 },
  team: { monthlyPriceCents: 10_000 },
};

export type Body = Record<string, unknown>;
type Answer = { status: number; body: Body } | 'hang' | 'drop';

export interface StripeRequest {
  method: string;
  path: string;
  /** Flat, as v1 sends them: { 'metadata[sale_id]': '...' }. For v2 the JSON. */
  params: Body;
  headers: IncomingMessage['headers'];
}

export interface StripeServer {
  url: string;
  requests: StripeRequest[];
  /** What to say to "GET /v1/refunds": one after the other, and then the last one again. */
  on: (route: string, ...answers: (Body | Answer)[]) => void;
  /** The parameters of the only request to this route. */
  sent: (route: string) => Body;
  close: () => Promise<void>;
}

/** An object as Stripe describes it, with some values changed. */
export function example(name: keyof typeof fixtures, values: Body = {}): Body {
  return { ...fixtures[name], ...values };
}

export const list = (...data: Body[]): Body => ({
  object: 'list',
  data,
  has_more: false,
  url: '/',
});

export const status = (code: number, body: Body): Answer => ({ status: code, body });

/** The message is what Stripe could quote. It must not come out of the adapter. */
export const refusal = (code: number, error: Body): Answer =>
  status(code, {
    error: {
      type: 'invalid_request_error',
      message: 'No such person: jenny@example.com',
      ...error,
    },
  });

/** Stripe gives only the id of a charge or a bill, unless the request asks for all of it. */
function toText(body: Body, expanded: string | undefined): string {
  return JSON.stringify(body, (key, value: Body | string | null) => {
    const isShort = ['charge', 'latest_charge', 'latest_invoice'].includes(key) && key !== expanded;
    return isShort && value instanceof Object ? value['id'] : value;
  });
}

/** Gives fixed answers. A request that nobody expects gets a 404, as at Stripe. */
export async function startStripe(): Promise<StripeServer> {
  const answers = new Map<string, Answer[]>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    let text = '';
    for await (const part of req as AsyncIterable<Buffer>) text += part.toString();
    const isJson = req.headers['content-type'] === 'application/json' && text !== '';
    const form = text === '' ? searchParams : new URLSearchParams(text);
    const expanded = form.get('expand[0]')?.split('.').at(-1); // we never ask for two
    stripe.requests.push({
      method: req.method ?? '',
      path: pathname,
      params: isJson ? (JSON.parse(text) as Body) : Object.fromEntries(form),
      headers: req.headers,
    });
    const left = answers.get(`${req.method} ${pathname}`) ?? [];
    const answer = (left.length > 1 ? left.shift() : left[0]) ?? missing;
    if (answer === 'hang') return;
    if (answer === 'drop') return void req.socket.destroy();
    res
      .writeHead(answer.status, { 'content-type': 'application/json', 'request-id': 'req_1' })
      .end(toText(answer.body, expanded));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => req.socket.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const stripe: StripeServer = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: [],
    on: (route, ...all) => {
      const isAnswer = (one: Body | Answer): one is Answer =>
        typeof one === 'string' || (typeof one['status'] === 'number' && 'body' in one);
      answers.set(
        route,
        all.map((one) => (isAnswer(one) ? one : { status: 200, body: one })),
      );
    },
    sent: (route) => {
      const found = stripe.requests.filter(({ method, path }) => `${method} ${path}` === route);
      if (found.length !== 1 || !found[0]) throw new Error(`${found.length} requests: ${route}`);
      return found[0].params;
    },
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  return stripe;
}

const missing = refusal(404, { code: 'resource_missing', param: 'id' });

export const paymentsAt = (url: string, options: Partial<StripePaymentsOptions> = {}) =>
  createStripePayments({
    secretKey: KEY,
    webhookSecret: WEBHOOK_SECRET,
    isOn: true,
    appUrl: 'https://app.example.com',
    plans: PLANS,
    timeoutMs: 2_000,
    retries: 0,
    url,
    ...options,
  });

/** What a call throws. Nothing in it, or in its causes, may be a secret, a person or a text of Stripe. */
export async function failureOf(call: Promise<unknown> | (() => unknown)): Promise<unknown> {
  let failure: unknown;
  try {
    await (typeof call === 'function' ? call() : call);
  } catch (error) {
    failure = error;
  }
  if (failure === undefined) throw new Error('It did not fail');
  const everything = inspect(failure, { depth: 10, showHidden: true });
  const leak = /topsecret|_secret_|jenny|No such/i.exec(everything);
  if (leak !== null) throw new Error(`"${leak[0]}" came out`);
  return failure;
}
