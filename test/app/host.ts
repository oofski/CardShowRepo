/**
 * Everything that the app needs, for one run of the browser tests: a database of its own, the API and the worker in this
 * process, and the built app next to it. The servers for sign-in and photos are the real ones of compose.yaml. Stripe is
 * the stand-in that all our tests use, so this file is what makes the app testable, and the app has no code for tests.
 *
 * servers.ts starts it, once with PAYMENTS=off and once with on. It ends when servers.ts lets go of it, in whatever way.
 */
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { businessConfig, loadConfig } from '@app/config';
import { createTestDatabase } from '@app/db/testing';
import { createLogger, exitOnFatalError } from '@app/observability';
import { createPush, createSupabaseStorage } from '@app/providers';
import {
  createFakeGrader,
  createFakePayments,
  type FakeCard,
  type FakeCert,
  type FakePhone,
  startFakePushService,
} from '@app/providers/testing';

import { startApi } from '../../apps/api/src/start.ts';
import { startTestWorker } from '../../apps/worker/src/test-world.ts';
import { startWorker } from '../../apps/worker/src/worker.ts';
import { findPort, type Site, startWeb } from './web.ts';

/** What the form of Stripe in the browser says when it is sent (fake-stripe.js). */
interface Form {
  clientSecret: string;
  card: FakeCard;
}

// Ctrl-C in a terminal reaches this process too. It ends after the tests and not before them.
process.on('SIGINT', () => {});

/** What has to be undone, the last one first. */
const undo: (() => Promise<unknown>)[] = [];

async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const part of request as AsyncIterable<Buffer>) text += part.toString();
  return JSON.parse(text);
}

async function start(): Promise<Site> {
  const hasPayments = process.env['PAYMENTS'] === 'on';
  const databaseServer =
    process.env['TEST_DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:54329/postgres';
  const database = await createTestDatabase(databaseServer);
  undo.push(database.drop);
  // Without payments the app is as it is online, and there our team can test (D73). The other one has no testing mode.
  const testDatabase = hasPayments ? undefined : await createTestDatabase(databaseServer);
  if (testDatabase) undo.push(testDatabase.drop);
  const [apiPort, webPort] = [await findPort(), await findPort()];
  const appUrl = `http://127.0.0.1:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const { d: privateKey = '' } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  }).privateKey.export({ format: 'jwk' });
  const config = loadConfig({
    APP_ENV: 'local',
    DATABASE_URL: database.owner.url,
    API_PORT: String(apiPort),
    APP_URL: appUrl,
    AUTH_URL: process.env['AUTH_URL'],
    STORAGE_URL: process.env['STORAGE_URL'],
    // As in production, so that the tests of the admin pages meet the question for the code.
    ADMIN_SECOND_FACTOR: 'required',
    PUSH_PRIVATE_KEY: privateKey,
  });
  const logger = createLogger({ service: 'app-tests', level: 'error', rawErrorMessages: true });
  exitOnFatalError(logger);
  const reportError = (error: unknown) => logger.error({ err: error }, 'reported');

  const payments = createFakePayments({ isOn: hasPayments, canAsk: hasPayments });
  /** Whose card a form saves. Only Stripe knows that from the secret. */
  const customers = new Map<string, string>();
  const startSavingCard = async (customerRef: string) => {
    const answer = await payments.provider.startSavingCard(customerRef);
    customers.set(answer.clientSecret, customerRef);
    return answer;
  };
  const provider = Object.assign(Object.create(payments.provider) as typeof payments.provider, {
    startSavingCard,
  });

  // Without payments the app is as it is online, where no grader has said yet that we may ask it.
  const grader = createFakeGrader('PSA');
  // As the settings make it out of TESTING_DATABASE: each connection asks for this name, and there are few of them.
  const inTestWorld = testDatabase && {
    ...testDatabase.config,
    poolMax: 2,
    mustBe: new URL(testDatabase.config.url).pathname.slice(1),
  };
  const api = await startApi(
    {
      ...config,
      database: database.config,
      testWorld: inTestWorld && { database: inTestWorld, migrateDatabase: inTestWorld },
    },
    {
      logger,
      reportError,
      payments: provider,
      graders: hasPayments ? [grader.provider] : [],
    },
  );
  undo.push(() => api.stop());
  // In place of Google and Apple. The API takes only their addresses, so a test writes the phone into the table itself.
  const push = await startFakePushService();
  const phones: FakePhone[] = [];
  undo.push(() => push.close());
  const storage = createSupabaseStorage({
    ...config.storage,
    maxBytes: businessConfig.photos.uploadBytes,
  });
  const worker = await startWorker({
    database: database.config,
    logger,
    reportError,
    graders: [],
    notifiers: [
      createPush({
        privateKey,
        appUrl,
        timeoutMs: 5_000,
        isAllowed: (endpoint) => endpoint.startsWith(push.url),
      }),
    ],
    storage,
    payments: provider,
  });
  undo.push(() => worker.stop(5_000));
  if (inTestWorld) {
    const testWorker = startTestWorker({
      database: inTestWorld,
      logger,
      reportError,
      storage,
      appUrl,
    });
    undo.push(() => testWorker.stop(5_000));
  }

  /** Stripe tells us at once what has happened. */
  async function deliver(): Promise<void> {
    for (const { body, signature } of payments.takeEvents()) {
      const answer = await fetch(`${apiUrl}/v1/webhooks/stripe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': signature },
        body: new Uint8Array(body),
      });
      if (!answer.ok) throw new Error(`The webhook answered ${answer.status}`);
    }
  }
  const delivery = setInterval(() => {
    deliver().catch(reportError);
  }, 100);
  undo.push(async () => clearInterval(delivery));

  async function sendForm({ clientSecret, card }: Form): Promise<unknown> {
    const customerRef = customers.get(clientSecret);
    if (customerRef !== undefined)
      return { status: 'succeeded', id: payments.addCard(customerRef, card) };
    const paymentRef = clientSecret.replace(/_secret$/, '');
    await payments.finishAsBuyer(paymentRef, card);
    return { status: payments.payments().find(({ ref }) => ref === paymentRef)?.status };
  }
  async function obey({ name, args }: { name: string; args: unknown[] }): Promise<unknown> {
    if (name === 'sendForm') return sendForm(args[0] as Form);
    if (name === 'addPhone') return phones[phones.push(push.addPhone()) - 1];
    if (name === 'phones') return phones; // with the messages that each one got
    if (name === 'sayAsGrader') return grader.say(args[0] as string, args[1] as FakeCert);
    if (name === 'askedOfGrader') return grader.asked;
    const work: unknown = Reflect.get(payments, name);
    if (typeof work !== 'function') throw new Error(`The stand-in cannot do ${name}`);
    return Reflect.apply(work, payments, args);
  }
  const control = createServer((request, response) => {
    readBody(request)
      .then((order) => obey(order as { name: string; args: unknown[] }))
      .then(
        (result) => response.end(JSON.stringify({ result })),
        (error: unknown) => response.writeHead(500).end(String(error)),
      );
  }).listen(0, '127.0.0.1');
  await once(control, 'listening');
  undo.push(async () => {
    control.closeAllConnections();
    control.close();
  });

  const web = await startWeb(webPort, {
    APP_URL: appUrl,
    API_URL: apiUrl,
    AUTH_URL: config.auth.url,
    STORAGE_URL: config.storage.url,
    ...(hasPayments && { STRIPE_PUBLISHABLE_KEY: 'pk_test_stand_in' }),
    // One of the two has the button, although the sign-in server of this machine does not know Microsoft (portal.spec.ts).
    MICROSOFT_SIGN_IN: hasPayments ? 'off' : 'on',
  });
  undo.push(() => web.stop());
  return {
    appUrl,
    apiUrl,
    authUrl: config.auth.url,
    storageUrl: config.storage.url,
    controlUrl: `http://127.0.0.1:${(control.address() as AddressInfo).port}`,
    databaseUrl: database.owner.url,
    ...(testDatabase && { testDatabaseUrl: testDatabase.owner.url }),
  };
}

const complain = (error: unknown) =>
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);

/** Lets the start come to its end first. Otherwise something could start after all has ended. */
async function end(): Promise<void> {
  const code = await started.then(
    () => 0,
    () => 1,
  );
  for (const step of undo.toReversed()) await step().catch(complain);
  process.exit(code);
}
const started = start();
let ending: Promise<void> | undefined;
process.once('disconnect', () => {
  ending ??= end();
});
started.then(
  (site) => {
    // Whoever has started this can be gone already.
    if (process.connected) process.send?.(site);
    else ending ??= end();
  },
  (error: unknown) => {
    complain(error);
    ending ??= end();
  },
);
