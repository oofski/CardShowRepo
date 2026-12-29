import { certLookups, items } from '@app/db';
import { eq } from 'drizzle-orm';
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
  grade: 'GEM MINT 9.5',
};
/** Not of PSA: the table refuses its answers. */
const slab = (certNumber: string, grade = '9.5') => ({ grader: 'BGS', certNumber, grade }) as const;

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
    expect(await api.db.$count(items, eq(items.certNumber, '84512277'))).toBe(0);
  });

  it('shows what the grader said, and which own items have the number', async () => {
    await api.db
      .insert(certLookups)
      .values({ ...slab('0055555555'), status: 'found', record: RECORD });
    const own = await api.addItem(sellerId, slab('0055555555'));
    const stranger = await api.addPerson();
    await api.addItem(await api.addSeller(stranger), slab('0055555555'));
    const response = await scan({ code: '055555555', grader: 'BGS' });
    expect(response.json()).toMatchObject({ check: 'found', record: RECORD, itemIds: [own] });
  });

  it('does not tell that a stranger has the slab', async () => {
    const [cert, stranger] = [slab('0066666666'), await api.addPerson()];
    await api.db.insert(certLookups).values({ ...cert, status: 'found', record: RECORD });
    const id = await api.addItem(await api.addSeller(stranger), cert);
    const answer = async () =>
      (await scan({ code: '66666666', grader: 'BGS' })).json<Record<string, unknown>>();
    expect(await answer()).toMatchObject({ check: 'not_checked', record: null });
    await api.db.update(items).set({ visibility: 'teaser' }).where(eq(items.id, id));
    expect(await answer()).toMatchObject({ check: 'found', record: RECORD });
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
    { ...slab('0070000001'), status: 'found', record: { ...RECORD, grade: 'NM-MT 8' } },
    { ...slab('0070000002'), status: 'not_found', record: null },
    { ...slab('0070000003'), status: 'inactive', record: null },
    { ...slab('0070000004'), status: 'found', record: RECORD },
    { ...slab('0070000005'), status: 'found', record: { ...RECORD, grade: 'UNAVAILABLE' } },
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
    // Nobody else learns from it that someone has this box.
    const stranger = await api.addPerson();
    await api.addSeller(stranger);
    const other = await api.call(stranger, 'POST', '/v1/scan/upc', { code: upc });
    expect(other.json()).toEqual({ upc, product: null });
    expect((await scanBox('8 87521 12435 0')).json()).toMatchObject({
      upc,
      product: sealedProduct,
    });
  });

  it('reads the short code of a small pack', async () => {
    const scanPack = (body: Record<string, unknown>) =>
      api.call(owner, 'POST', '/v1/scan/upc', body);
    const upc = '00042100005264';
    expect((await scanPack({ code: '04252614' })).json()).toMatchObject({ upc });
    expect((await scanPack({ code: '04252614', format: 'upc_e' })).json()).toMatchObject({ upc });
  });

  it('notices a digit that is wrong', async () => {
    const response = await scanBox('887521124351');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'not_a_upc' } });
  });
});
