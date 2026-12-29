import { randomUUID } from 'node:crypto';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { createRows, PUBLIC, type Row } from './foreign-id-rows.ts';
import { findIdFields } from './id-fields.ts';
import { ROUTES } from './permission-routes.ts';
import { type Caller, createScene, prepare, type Role, ROLES } from './permission-table.ts';
import { startTestApi, type TestApi } from './test-api.ts';

// Whoever sends the id of something that is not for them must not learn that it exists. So the answer has to be the one
// for an id that does not exist, and it must take about the same time.

let api: TestApi;
let fields: string[];
let rows: Record<string, Row>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
  fields = await findIdFields(api.app);
  rows = await createRows(api);
});
afterAll(() => api.close());

const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** An answer without what is different each time. */
const plain = (text: string) =>
  text
    .replaceAll(ID, 'ID')
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME')
    .replaceAll(/\bu_[0-9a-f]{8}_[0-9a-f]{4}\b/g, 'HANDLE');

type Method = Parameters<TestApi['call']>[1];
interface Request {
  method: Method;
  url: string;
  body: Record<string, unknown> | string | undefined;
}
/** What somebody gets, and how often that asks the database. */
async function ask(who: Caller, { method, url, body }: Request) {
  const query = vi.spyOn(Client.prototype, 'query');
  const response = await api.call(who, method, url, body);
  const queries = query.mock.calls.length;
  query.mockRestore();
  return { status: response.statusCode, body: plain(response.body), queries };
}

type Answer = Awaited<ReturnType<typeof ask>>;
const isSame = (foreign: Answer, unknown: Answer, moreQueries = 1) =>
  foreign.status === unknown.status &&
  foreign.body === unknown.body &&
  Math.abs(foreign.queries - unknown.queries) <= moreQueries;

/** The request of a row, with this id in the place that the field names. */
function requestFor(field: string, { path = {}, query = '', body }: Row, id: string): Request {
  const [method = '', route = '', place = '', name = ''] = field.split(' ');
  const ids = place === 'path' ? { ...path, [name]: id } : path;
  const search = new URLSearchParams(query);
  if (place === 'query') search.set(name, id);
  const url = route.replaceAll(/\{(\w+)\}/g, (_, param: string) => ids[param] ?? '');
  const sent = place === 'body' && typeof body !== 'function' ? { ...body, [name]: id } : body;
  return {
    method: method as Method,
    url: search.size === 0 ? url : `${url}?${search.toString()}`,
    body: typeof sent === 'function' ? sent(id) : sent,
  };
}

const isClientId = (field: string) => field.endsWith(' body clientId');
/** The first id of a path, where a stranger is refused. What the permission table has is enough for these. */
const isRefused = (field: string) => {
  const [method, route = '', place, name] = field.split(' ');
  const expected = ROUTES[`${method} ${route}`]?.expected.otherOwner;
  const isFirst = /\{(\w+)\}/.exec(route)?.[1] === name;
  return place === 'path' && isFirst && typeof expected === 'string';
};

it('knows every field for an id that a request can have', () => {
  const others = fields.filter((field) => !(field in rows) && !(field in PUBLIC));
  // A new one needs a row in foreign-id-rows.ts, or a reason there why everybody may use every id.
  expect(others.filter((field) => !isClientId(field) && !isRefused(field))).toEqual([]);
  // And what is not there any more needs none.
  expect(
    [...Object.keys(rows), ...Object.keys(PUBLIC)].filter((one) => !fields.includes(one)),
  ).toEqual([]);
  expect(Object.keys(PUBLIC).filter((field) => field in rows)).toEqual([]);
  expect(fields.length).toBeGreaterThan(140);
});

it('gives the same answer for an id of somebody else as for one that does not exist', async () => {
  const wrong: unknown[] = [];
  for (const [field, row] of Object.entries(rows)) {
    const nothing = field.includes('paymentMethodId') ? 'pm_none' : randomUUID();
    const unknown = await ask(row.who, requestFor(field, row, nothing));
    for (const id of row.foreign) {
      const foreign = await ask(row.who, requestFor(field, row, id));
      if (!isSame(foreign, unknown, row.moreQueries)) wrong.push({ field, foreign, unknown });
    }
    if (row.own === undefined) continue;
    // Otherwise something else could be wrong with all of these requests.
    const own = await ask(row.who, requestFor(field, row, row.own));
    if (own.status >= 300 || own.body === unknown.body) wrong.push({ field, own });
  }
  expect(wrong).toEqual([]);
}, 60_000);

describe('the thing in the path, for a stranger', () => {
  const operations = Object.entries(ROUTES).filter(([operation]) => {
    const [, name] = /\{(\w+Id)\}/.exec(operation) ?? [];
    return name !== undefined && isRefused(`${operation} path ${name}`);
  });

  it.each(operations)('%s', async (operation, route) => {
    const scene = await createScene(api);
    const stranger = await ROLES.otherOwner(scene);
    const request = await prepare(scene, operation, route, stranger);
    const url = request.url.replaceAll(ID, () => randomUUID());
    expect(url).not.toBe(request.url);
    const foreign = await ask(stranger, request);
    const unknown = await ask(stranger, { ...request, url });
    expect([foreign, unknown, isSame(foreign, unknown)]).toEqual([foreign, unknown, true]);
    expect(`${foreign.status} ${/"code":"(\w+)"/.exec(foreign.body)?.[1]}`).toBe(
      route.expected.otherOwner,
    );
  });
});

describe('an id that the phone of somebody else has made', () => {
  const operations = [
    'POST /v1/items',
    'POST /v1/me/collection',
    'POST /v1/items/{itemId}/offers',
    'POST /v1/offers/{offerId}/counter',
    'POST /v1/bids',
    'POST /v1/items/{itemId}/mark-sold',
    'POST /v1/seller/expenses',
    'POST /v1/threads',
    'POST /v1/threads/{threadId}/messages',
    'POST /v1/admin/changes',
  ];

  it('is tried for each of these fields', () => {
    const found = fields.filter(isClientId).map((field) => field.replace(' body clientId', ''));
    expect(found.toSorted()).toEqual(operations.toSorted());
  });

  it.each(operations)('changes nothing: %s', async (operation) => {
    const route = ROUTES[operation];
    if (route === undefined) throw new Error('There is no such route');
    const role = (['owner', 'user', 'admin'] as Role[]).find((one) => route.expected[one] === 201);
    if (role === undefined) throw new Error('None of them may do it');
    const start = async () => {
      const scene = await createScene(api);
      const caller = await ROLES[role](scene);
      const request = await prepare(scene, operation, route, caller);
      return (clientId: string) =>
        ask(caller, { ...request, body: { ...(request.body as object), clientId } });
    };
    const [theirs, mine, other] = [await start(), await start(), await start()];
    const clientId = randomUUID();
    expect((await theirs(clientId)).status).toBe(201);
    const [foreign, unknown] = [await mine(clientId), await other(randomUUID())];
    expect([foreign, unknown, isSame(foreign, unknown)]).toEqual([foreign, unknown, true]);
    expect((await mine(clientId)).status).toBe(200); // it is known now
  });
});
