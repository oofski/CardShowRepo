import { auditLog, createJobSender, createPool, ratings } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { buildApp } from '../src/app.ts';
import type { ReportError } from '../src/errors.ts';
import { LOCAL, startTestApi, type TestApi } from './test-api.ts';
import { dealTools } from './test-deals.ts';

/** Easy to find, wherever they turn up. */
const REPORT = 'the note of the reporter is private';
const NOTICE = 'the words of the admin are private';
const ANSWER = 'the answer of the person is private';
const OUTCOME = 'the last words of the admin are private';
const REPORTER = 'Rita Rosella';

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
    adminsNeedSecondFactor: true,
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

it('nobody who is reported learns of it, and no words are in a log, a job or the history', async () => {
  const deals = dealTools(api);
  const deal = await deals.addDeal('completed');
  const { owner, staff, buyer, sellerId, saleId, itemId: soldId } = deal;
  const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
  const reporter = await api.addPerson({}, { displayName: REPORTER });
  const [admin, second] = [
    await api.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
    await api.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
  ];
  const people = { owner, staff, buyer, reporter, admin, second };
  type Who = keyof typeof people;

  /** Who has read which words, or that someone has reported them. */
  const found = new Set<string>();
  async function call(
    who: Who,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
  ) {
    const response = await app.inject({
      method,
      url: `/v1${url}`,
      headers: { authorization: `Bearer ${await api.auth.tokenFor(people[who])}` },
      ...(body !== undefined && { payload: body }),
    });
    const text = response.body + JSON.stringify(response.headers);
    const words = { REPORT, NOTICE, ANSWER, OUTCOME, REPORTER, handle: reporter.handle };
    for (const [name, word] of Object.entries(words)) {
      if (who !== 'admin' && who !== 'second' && text.includes(word))
        found.add(`${who} reads ${name}`);
    }
    return response;
  }
  const act = async (who: Who, method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) => {
    const response = await call(who, method, url, body);
    expect([url, response.statusCode < 300]).toEqual([url, true]);
    return response.json<{ id: string; message: { id: string }; thread: { id: string } }>();
  };
  /** Every page on which something about a report could turn up. */
  async function lookAround() {
    const pages = [
      '/me',
      '/me/notices',
      '/items?limit=100',
      `/items/${itemId}`,
      `/items/${soldId}`,
      `/listings/${itemId}`,
      `/listings?seller=${owner.handle}`,
      `/sales/${saleId}`,
      '/sales?as=seller',
      '/sales?as=buyer',
      '/threads?side=buying',
      '/threads?side=selling',
      '/deals?tab=closed',
      '/blocks',
      `/sellers/${owner.handle}/ratings`,
      '/admin/reports',
      '/admin/notices',
      `/admin/users/${owner.handle}`,
    ];
    for (const who of ['owner', 'staff', 'buyer', 'reporter'] as const) {
      for (const url of pages) await call(who, 'GET', url);
    }
  }

  const started = await act('buyer', 'POST', '/threads', { itemId, body: 'Hello' });
  const answered = await act('staff', 'POST', `/threads/${started.thread.id}/messages`, {
    body: 'Go',
  });
  await deals.post(owner, `/sales/${saleId}/rating`, { stars: 5 });
  await deals.post(buyer, `/sales/${saleId}/rating`, { stars: 1, comment: 'A crook' });
  const isTheirs = and(eq(ratings.saleId, saleId), eq(ratings.side, 'buyer'));
  const [rating] = await api.db.select().from(ratings).where(isTheirs);

  const words = { reason: 'scam', note: NOTICE };
  const outcome = { decision: 'keep', note: OUTCOME };
  // Every kind of report, and every kind of decision about it.
  const steps = [
    ['reporter', { itemId }, 'remove', 'owner'],
    ['buyer', { messageId: answered.id }, 'warn', 'staff'],
    ['reporter', { ratingId: rating?.id }, 'remove', 'buyer'],
    ['reporter', { handle: owner.handle }, 'suspend', 'owner'],
  ] as const;
  for (const [who, target, decision, about] of steps) {
    const report = await act(who, 'POST', '/reports', { ...target, reason: 'scam', note: REPORT });
    await lookAround();
    await call('admin', 'GET', `/admin/reports/${report.id}`);
    await call('admin', 'GET', `/admin/reports/${report.id}/conversation`);
    await act('admin', 'POST', `/admin/reports/${report.id}/decision`, {
      reportIds: [report.id],
      decision,
      ...words,
    });
    await lookAround();
    const list = (await call(about, 'GET', '/me/notices')).json<{ notices: { id: string }[] }>();
    const noticeId = list.notices[0]?.id;
    await act(about, 'POST', `/me/notices/${noticeId}/answer`, { text: ANSWER });
    await act('second', 'POST', `/admin/notices/${noticeId}/decision`, outcome);
    await lookAround();
    await act('admin', 'POST', `/admin/notices/${noticeId}/decision`, {
      ...outcome,
      decision: 'withdraw',
    });
    // Refused before it reaches the database, which would write the whole row into its log.
    await call(about, 'POST', `/me/notices/${noticeId}/answer`, { text: `${ANSWER} \u0000` });
  }
  await act('admin', 'POST', `/admin/items/${itemId}/removal`, words);
  await act('admin', 'DELETE', `/admin/items/${itemId}/removal`, { note: OUTCOME });
  await act('admin', 'PATCH', `/admin/users/${owner.handle}`, { status: 'suspended', ...words });
  await act('admin', 'PATCH', `/admin/users/${owner.handle}`, { status: 'active', note: OUTCOME });
  await lookAround();

  // Only whom it is about, and the staff who work with an item.
  expect([...found].toSorted()).toEqual([
    'buyer reads ANSWER',
    'buyer reads NOTICE',
    'buyer reads OUTCOME',
    'owner reads ANSWER',
    'owner reads NOTICE',
    'owner reads OUTCOME',
    'reporter reads REPORTER', // on their own account
    'reporter reads handle',
    'staff reads ANSWER',
    'staff reads NOTICE',
    'staff reads OUTCOME',
  ]);
  const jobs = await api.database.query('select name, data, output from pgboss.job');
  const history = await api.db.select().from(auditLog);
  expect(logs.length).toBeGreaterThan(100);
  for (const place of [logs, jobs, history, reportError.mock.calls]) {
    const text = JSON.stringify(place);
    for (const secret of [REPORT, NOTICE, ANSWER, OUTCOME]) expect(text).not.toContain(secret);
  }
  expect(reportError).not.toHaveBeenCalled();
});
