import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { renderOpenApi } from '../src/openapi.ts';
import { ROUTES } from './permission-routes.ts';
import {
  createScene,
  outcomeOf,
  prepare,
  removeAll,
  type Role,
  ROLES,
} from './permission-table.ts';
import { startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let document: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
  document = await renderOpenApi(api.app);
});
afterAll(() => api.close());

const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const inCapitals = (text: string) => text.replaceAll(ID, (id) => id.toUpperCase());

// Some phones write their ids like this.
it.each(Object.keys(ROUTES))('%s takes ids in capitals', async (operation) => {
  const route = ROUTES[operation];
  const [method = '', path = ''] = operation.split(' ');
  const { paths } = JSON.parse(document) as { paths: Record<string, Record<string, object>> };
  const about = JSON.stringify(paths[path]?.[method.toLowerCase()] ?? {});
  if (route === undefined || !about.includes('"format":"uuid"')) return;
  await removeAll(api);
  const role = (['admin', 'owner', 'buyer', ...Object.keys(ROLES)] as Role[]).find(
    (one) => typeof route.expected[one] === 'number',
  );
  if (role === undefined) throw new Error('Nobody may use this route');
  const scene = await createScene(api);
  const caller = await ROLES[role](scene);
  const request = await prepare(scene, operation, route, caller);
  let { url, body } = request;
  // Whoever belongs to several sellers has to name one.
  const query = /"in":"query","name":"sellerId"|"name":"sellerId","in":"query"/.test(about);
  if (role === 'owner' && query)
    url += `${url.includes('?') ? '&' : '?'}sellerId=${scene.sellerId}`;
  if (role === 'owner' && typeof body === 'object' && /"sellerId":\{/.test(about) && !query) {
    body = { ...body, sellerId: scene.sellerId };
  }
  if (body !== undefined && typeof body !== 'string') {
    body = JSON.parse(inCapitals(JSON.stringify(body))) as Record<string, unknown>;
  }
  const answer = await api.call(caller, request.method, inCapitals(url), body);
  expect(outcomeOf(answer)).toBe(route.expected[role]);
  // And everybody gets the same spelling.
  expect(answer.body).toBe(answer.body.replaceAll(new RegExp(ID, 'gi'), (id) => id.toLowerCase()));
});

it('knows the id that a phone gave to something in either spelling', async () => {
  const owner = await api.addPerson();
  await api.addSeller(owner);
  const clientId = randomUUID();
  const card = {
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    player: 'Tiger',
  };
  const send = (id: string) => api.call(owner, 'POST', '/v1/items', { clientId: id, card });
  const [first, again] = [await send(clientId), await send(clientId.toUpperCase())];
  expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
  expect(again.json<{ id: string }>().id).toBe(first.json<{ id: string }>().id);
});

it('has one place that says what an id is', async () => {
  const folder = new URL('../src/', import.meta.url);
  const names = (await readdir(folder, { recursive: true })).filter((name) => name.endsWith('.ts'));
  const having = [];
  for (const name of names) {
    if ((await readFile(new URL(name, folder), 'utf8')).includes('.uuid(')) having.push(name);
  }
  expect(having).toEqual(['fields.ts']);
});
