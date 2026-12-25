import { certLookups } from '@app/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let owner: Person;
let sellerId: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  owner = await api.addPerson();
  sellerId = await api.addSeller(owner);
});
afterAll(() => api.close());

const scan = (body: Record<string, unknown>) => api.call(owner, 'POST', '/v1/scan/cert', body);
const RECORD = {
  year: '2018',
  brand: 'PANINI PRIZM',
  cardNumber: '280',
  player: 'LUKA DONCIC',
  variety: 'SILVER',
  grade: 'GEM MT 10',
};
const slab = (certNumber: string, grade = '10') => ({ grader: 'PSA', certNumber, grade }) as const;

describe('scanning a slab', () => {
  it('reads the code without saving anything', async () => {
    const response = await scan({ code: 'https://www.psacard.com/cert/84512277' });
    expect(response.json()).toEqual({
      grader: 'PSA',
      certNumber: '84512277',
      check: 'not_checked',
      record: null,
      page: 'https://www.psacard.com/cert/84512277',
      itemIds: [],
    });
    expect((await api.call(owner, 'GET', '/v1/items')).json()).toMatchObject({ items: [] });
  });

  it('shows what the grader said, and which own items have the number', async () => {
    await api.db
      .insert(certLookups)
      .values({ ...slab('55555555'), status: 'found', record: RECORD });
    const own = await api.addItem(sellerId, slab('55555555'));
    const stranger = await api.addPerson();
    await api.addItem(await api.addSeller(stranger), slab('55555555'));
    const response = await scan({ code: '055555555', grader: 'PSA' });
    expect(response.json()).toMatchObject({ check: 'found', record: RECORD, itemIds: [own] });
  });

  it.each([
    [{ code: '0012345678' }, 'grader_required'],
    [{ code: 'https://www.psacard.com/cert/84512277', grader: 'BGS' }, 'grader_differs'],
    [{ code: 'https://example.com/cert/84512277' }, 'not_a_cert'],
  ])('explains %j', async (body, code) => {
    const response = await scan(body);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code } });
    expect(response.body).not.toContain(body.code);
  });
});

it('flags what does not agree with the grader', async () => {
  const lookups = [
    { ...slab('70000001'), status: 'found', record: { ...RECORD, grade: 'NM-MT 8' } },
    { ...slab('70000002'), status: 'not_found', record: null },
    { ...slab('70000003'), status: 'inactive', record: null },
    { ...slab('70000004'), status: 'found', record: RECORD },
    { ...slab('70000005'), status: 'found', record: { ...RECORD, grade: 'UNAVAILABLE' } },
  ] as const;
  await api.db.insert(certLookups).values([...lookups]);
  const seen: unknown[] = [];
  for (const { certNumber } of lookups) {
    const id = await api.addItem(sellerId, slab(certNumber));
    const item = (await api.call(owner, 'GET', `/v1/items/${id}`)).json<{
      slab: { check: string };
      flags: string[];
    }>();
    seen.push([item.slab.check, item.flags]);
  }
  expect(seen).toEqual([
    ['found', ['grade_differs']],
    ['not_found', ['cert_not_found']],
    ['inactive', ['cert_inactive']],
    ['found', []],
    ['found', []],
  ]);
});

describe('scanning a box', () => {
  const scanBox = (code: string) => api.call(owner, 'POST', '/v1/scan/upc', { code });

  it('finds the product that the catalog has', async () => {
    const upc = '00887521124350';
    expect((await scanBox('0887521124350')).json()).toEqual({ upc, product: null });
    const sealedProduct = {
      upc,
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Series 1',
      boxType: 'hobby_box',
    };
    await api.call(owner, 'POST', '/v1/items', { sealedProduct });
    expect((await scanBox('8 87521 12435 0')).json()).toMatchObject({
      upc,
      product: sealedProduct,
    });
  });

  it('notices a digit that is wrong', async () => {
    const response = await scanBox('887521124351');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'not_a_upc' } });
  });
});
