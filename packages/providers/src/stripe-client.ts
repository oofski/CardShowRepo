import Stripe from 'stripe';

import { PaymentsOffError, ProviderRefusedError, ProviderUnavailableError } from './errors.ts';

export interface StripeClientOptions {
  /** sk_test_... or rk_test_... */
  secretKey: string;
  /** For one try. */
  timeoutMs: number;
  /** The package repeats a request with the same key after a lost connection, a 409 or a 5xx. */
  retries: number;
  /** Something else than Stripe, for tests. */
  url?: string;
}

/** Every request goes through this client, also those of scripts, so nothing can move real money. */
export function createStripeClient(options: StripeClientOptions): Stripe {
  const { secretKey, timeoutMs, retries, url } = options;
  if (!/^(sk|rk)_test_/.test(secretKey)) {
    throw new Error('Only a test key of Stripe is allowed (sk_test_... or rk_test_...)');
  }
  const server = url === undefined ? undefined : new URL(url);
  return new Stripe(secretKey, {
    // The type check fails when an update of the package changes it. Then read the changelog first.
    apiVersion: '2026-12-16.endive',
    timeout: timeoutMs,
    maxNetworkRetries: retries,
    telemetry: false,
    httpClient: createStrictHttpClient(),
    ...(server && { host: server.hostname, port: server.port, protocol: 'http' }),
  });
}

/** The package takes an answer for a success when it has no "error" in it, even with the status 502. */
function createStrictHttpClient(): ReturnType<typeof Stripe.createNodeHttpClient> {
  const http = Stripe.createNodeHttpClient();
  const send = http.makeRequest.bind(http);
  http.makeRequest = async (...request) => {
    const response = await send(...request);
    const read = response.toJSON.bind(response);
    response.toJSON = async () => {
      const body: unknown = await read();
      const isError = typeof body === 'object' && body !== null && 'error' in body;
      if (response.getStatusCode() >= 400 && !isError) throw new Error('Not an answer of Stripe');
      return body;
    };
    return response;
  };
  return http;
}

/** Never lets an error of the package out: it can hold a client secret, an email address or a name. */
export async function askStripe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toOurError(error);
  }
}

function toOurError(error: unknown): Error {
  const ours = [ProviderRefusedError, ProviderUnavailableError, PaymentsOffError];
  if (error instanceof Error && ours.some((kind) => error instanceof kind)) return error;
  if (!(error instanceof Stripe.errors.StripeError)) {
    return unavailable(error instanceof Error ? error.name : 'Error');
  }
  const code = error.code ?? error.rawType;
  // A wrong key (401, 403), a conflict (409) and a limit (429) say nothing about the request itself.
  const isAnswer = [400, 402, 404].includes(error.statusCode ?? 0);
  if (!isAnswer || code === undefined || NO_ANSWERS.has(code)) return unavailable(error.type, code);
  return new ProviderRefusedError('Stripe', code);
}

/** These can come with a status 400. The first says that a key was used before for something else. */
const NO_ANSWERS = new Set(['idempotency_error', 'rate_limit']);

export function unavailable(type: string, code?: string): ProviderUnavailableError {
  const cause = Object.assign(new Error(code ?? type), { name: type, code });
  return new ProviderUnavailableError('Stripe', cause);
}
