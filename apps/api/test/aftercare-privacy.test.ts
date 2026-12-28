import { auditLog, createJobSender, createPool, sales } from '@app/db';
import { findSecrets } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { buildApp } from '../src/app.ts';
import type { ReportError } from '../src/errors.ts';
import { LOCAL, startTestApi, type TestApi } from './test-api.ts';
import { dealTools, type SaleBody } from './test-deals.ts';

/** Easy to find, wherever they turn up. */
const SECRETS = {
  shipTo: '77 Zebra Hollow',
  shipToName: 'Bea Zebrafinch',
  returnTo: '9 Quokka Court',
  number: '1Z5R89390357567127',
  returnNumber: '986578788855',
  note: 'the note of the buyer is private',
  answer: 'the note of the seller is private',
  decision: 'the note of the admin is private',
  comment: 'this comment comes from the buyer',
  reply: 'this comment comes from the seller',
} as const;

let api: TestApi;
let app: FastifyInstance;
const logs: string[] = [];
const reportError = vi.fn<ReportError>();
const closers: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  const { config } = api.database;
  const pool = createPool(config, { applicationName: 'test', onConnectionError: () => {} });
  const jobs = createJobSender(config, () => {});
  app = await buildApp({
    ...LOCAL,
    logger: createLogger(
      { service: 'api', level: 'trace', rawErrorMessages: false },
      { write: (line) => void logs.push(line) },
    ),
    reportError,
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    adminsNeedSecondFactor: false,
    pool,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    payments: api.payments.provider,
    storage: api.photoStorage,
    jobs,
  });
  closers.push(
    () => app.close(),
    () => jobs.stop(),
    () => pool.end(),
  );
});
afterAll(async () => {
  for (const close of closers) await close();
  await api.close();
});

it('an address, a number and a note are only where someone needs them', async () => {
  const deals = dealTools(api);
  const buyerAddress = { name: SECRETS.shipToName, line1: SECRETS.shipTo, city: 'Plano' };
  const deal = await deals.addDeal('sold');
  const { owner, staff, buyer, itemId, saleId } = deal;
  const shipToId = await api.addAddress(buyer.id, { ...buyerAddress, postalCode: '75023' });
  await api.db.update(sales).set({ shipToId }).where(eq(sales.id, saleId));
  await api.addAddress(owner.id, { name: 'Olaf Owner', line1: SECRETS.returnTo, city: 'Waco' });
  const [sale] = await api.db.select().from(sales).where(eq(sales.id, saleId));
  const [admin, stranger] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
  const people = { buyer, owner, staff, admin, stranger };

  /** Who read which secret, where, and in which part of the deal. */
  const found = new Set<string>();
  const statuses: number[] = [];
  let part = '';
  async function call(
    who: keyof typeof people,
    method: 'GET' | 'POST',
    url: string,
    body?: object,
  ) {
    const response = await app.inject({
      method,
      url: `/v1${url}`,
      headers: { authorization: `Bearer ${await api.auth.tokenFor(people[who])}` },
      ...(body !== undefined && { payload: body }),
    });
    statuses.push(response.statusCode);
    const route = url.replace(/\?.*/, '').replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id');
    for (const [name, secret] of Object.entries(SECRETS)) {
      const text = response.body + JSON.stringify(response.headers);
      if (findSecrets(text, [secret]).length > 0)
        found.add(`${part}: ${who} reads ${name} in ${route}`);
    }
    return response;
  }
  /** Every page on which one of them could turn up, for everyone. */
  async function lookAround(name: string) {
    part = name;
    for (const who of ['buyer', 'owner', 'staff', 'admin', 'stranger'] as const) {
      for (const url of [
        `/sales/${saleId}`,
        `/sales?as=${who === 'buyer' ? 'buyer' : 'seller'}&limit=100`,
        '/deals?tab=closed',
        `/offers/${sale?.offerId}`,
        `/listings/${itemId}`,
        `/sellers/${owner.handle}/ratings`,
        '/admin/disputes',
        '/me',
      ]) {
        await call(who, 'GET', url);
      }
    }
  }
  const act = async (who: keyof typeof people, url: string, body?: Record<string, unknown>) => {
    const response = await call(who, 'POST', url, body);
    expect([url, response.statusCode < 300]).toEqual([url, true]);
    return response.json<SaleBody>();
  };
  // What someone who does something reads is the same page, so only the pages are listed below.
  part = 'acting';
  const paths = { sale: `/sales/${saleId}`, dispute: '' };

  await lookAround('paid');
  part = 'acting';
  // Refused before it reaches the database, which would write the whole row into its log.
  await call('owner', 'POST', `${paths.sale}/shipment`, {
    carrier: 'ups',
    trackingNumber: `${SECRETS.number} / ${SECRETS.shipTo}`,
  });
  await act('owner', `${paths.sale}/shipment`, { carrier: 'ups', trackingNumber: SECRETS.number });
  await lookAround('sent');
  part = 'acting';
  await act('buyer', `${paths.sale}/received`);
  await deals.addPhotoOf(deal, buyer);
  const opened = await act('buyer', `${paths.sale}/dispute`, {
    reason: 'fake',
    note: SECRETS.note,
  });
  paths.dispute = `/disputes/${opened.dispute?.id}`;
  await act('staff', `${paths.dispute}/answer`, { answer: 'contest', note: SECRETS.answer });
  await lookAround('disputed');
  await call('admin', 'GET', `/admin${paths.dispute}`);
  part = 'acting';
  await act('admin', `/admin${paths.dispute}/decision`, {
    decision: 'return',
    note: SECRETS.decision,
  });
  await lookAround('return');
  part = 'acting';
  const back = { carrier: 'fedex', trackingNumber: SECRETS.returnNumber };
  await act('buyer', `${paths.sale}/shipment`, back);
  await lookAround('returning');
  part = 'acting';
  await act('owner', `${paths.dispute}/answer`, { answer: 'contest', note: SECRETS.answer });
  await act('admin', `/admin${paths.dispute}/decision`, {
    decision: 'complete',
    note: SECRETS.decision,
  });
  await act('buyer', `${paths.sale}/rating`, { stars: 2, comment: SECRETS.comment });
  await lookAround('one has rated');
  part = 'acting';
  await act('owner', `${paths.sale}/rating`, { stars: 1, comment: SECRETS.reply });
  await lookAround('over');

  const both = (when: string, names: string[], sides = ['buyer', 'owner', 'staff']) =>
    sides.flatMap((who) => names.map((name) => `${when}: ${who} reads ${name} in /sales/id`));
  const readers = ['buyer', 'owner', 'staff', 'admin', 'stranger'];
  const NOTES = ['note', 'answer'];
  const DECIDED = [...NOTES, 'decision'];
  const expected = [
    ...both('paid', ['shipTo', 'shipToName']),
    ...both('sent', ['shipTo', 'shipToName', 'number']),
    ...both('disputed', ['number', ...NOTES]),
    ...both('disputed', ['shipTo', 'shipToName'], ['buyer']),
    ...['number', ...NOTES].map((name) => `disputed: admin reads ${name} in /admin/disputes/id`),
    ...both('return', ['number', ...DECIDED]),
    ...both('return', ['shipTo', 'shipToName', 'returnTo'], ['buyer']),
    ...both('returning', ['number', 'returnNumber', ...DECIDED]),
    ...both('returning', ['shipTo', 'shipToName', 'returnTo'], ['buyer']),
    ...both('one has rated', DECIDED),
    ...both('one has rated', ['comment'], ['buyer']),
    ...both('over', [...DECIDED, 'comment', 'reply']),
    ...readers.map(
      (who) => `over: ${who} reads comment in /sellers/${owner.handle}/ratings`, // only this one is public
    ),
  ];
  const seen = [...found].filter((line) => !line.startsWith('acting'));
  expect(seen.toSorted()).toEqual(expected.toSorted());
  // Nobody reads an address or a number by doing something, except on the same page and as an admin.
  for (const line of [...found].filter((one) => one.startsWith('acting'))) {
    expect(line).not.toMatch(/stranger/);
    expect(line).not.toMatch(/admin reads (shipTo|returnTo)/);
  }

  // Things go wrong too: once in the storage, and once in the database with all values in its error.
  api.storage.mode = 'down';
  const other = await deals.addDeal('delivered');
  Object.assign(people, { buyer: other.buyer, owner: other.owner });
  await call('buyer', 'POST', `/sales/${other.saleId}/evidence`, {
    contentType: 'image/webp',
    bytes: 1,
  });
  api.storage.mode = 'ok';
  await api.database.query(
    `alter table app.shipments add constraint broken check (carrier <> 'usps')`,
  );
  const broken = await deals.addDeal('sold');
  Object.assign(people, { owner: broken.owner });
  await call('owner', 'POST', `/sales/${broken.saleId}/shipment`, {
    carrier: 'usps',
    trackingNumber: '9400111206206406260787',
  });
  expect(statuses.slice(-2)).toEqual([503, 500]);

  const history = JSON.stringify(await api.db.select().from(auditLog));
  const jobRows = JSON.stringify(await api.database.query('select * from pgboss.job'));
  const reports = reportError.mock.calls.map(([, context]) => context);
  expect(logs.length).toBeGreaterThan(200);
  expect(logs.some((line) => line.includes('23514'))).toBe(true); // the failure of the database
  expect(jobRows).toContain('payments.step');
  expect(history).toContain('dispute.changed');
  const places = { logs: logs.join('\n'), history, jobRows, reports: JSON.stringify(reports) };
  const leaks = Object.entries(places).flatMap(([place, text]) =>
    findSecrets(text, [
      ...Object.values(SECRETS),
      '9400111206206406260787',
      '75023',
      'Plano',
      'Waco',
    ]).map((secret) => `${secret} in ${place}`),
  );
  expect(leaks).toEqual([]);
});
