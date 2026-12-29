import { certLookups, type Database, graderCalls, type items } from '@app/db';
import type { Grader } from '@app/domain';
import type { CertAnswer, GraderProvider } from '@app/providers';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';

import { checkCerts } from '../src/certs.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

let inventory: TestInventory;
let db: Database;
let pool: Pool;
beforeEach(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  ({ db, pool } = inventory);
});
afterEach(() => inventory.close());

const addItem = (certNumber: string | null, values: Partial<typeof items.$inferInsert> = {}) =>
  inventory.addItem({ grader: 'CGC', certNumber, ...values });
const NOT_FOUND: CertAnswer = { status: 'not_found', record: null };

/** A grader that notes what it is asked. */
function createGrader(
  answer: (certNumber: string) => CertAnswer = () => NOT_FOUND,
  grader: Grader = 'CGC',
) {
  const asked: string[] = [];
  const provider: GraderProvider = {
    grader,
    lookUp: async (certNumber) => {
      asked.push(certNumber);
      return answer(certNumber);
    },
  };
  return { asked, provider };
}
const check = (provider: GraderProvider, callsPerDay = 100) =>
  checkCerts(pool, [provider], ['CGC'], callsPerDay, new AbortController().signal);

it.each<[string, Grader[], string]>([
  ['nobody has allowed it', [], 'CGC, PSA'],
  ['only another one has allowed it', ['CGC'], 'PSA'],
])('asks nobody and writes nothing when %s', async (_name, kept, refused) => {
  const [psa, cgc] = [createGrader(undefined, 'PSA'), createGrader()];
  await addItem('84512277', { grader: 'PSA' });
  await addItem('4000000001');
  const query = vi.spyOn(pool, 'query');
  const { signal } = new AbortController();
  const work = checkCerts(pool, [cgc.provider, psa.provider], kept, 100, signal);
  await expect(work).rejects.toThrow(`No written permission to save the answers of ${refused}.`);
  expect(query).not.toHaveBeenCalled(); // not even for a number
  expect([psa.asked, cgc.asked]).toEqual([[], []]);
  expect(await db.$count(graderCalls)).toBe(0);
  expect(await db.$count(certLookups)).toBe(0);
});

it('has no place for an answer of PSA, also when the code tries', async () => {
  const save = (grader: Grader) =>
    db.insert(certLookups).values({ grader, certNumber: '84512277', ...NOT_FOUND });
  await expect(save('PSA')).rejects.toMatchObject({ cause: { constraint: 'cert_lookups_no_psa' } });
  await save('CGC');
  await expect(db.update(certLookups).set({ grader: 'PSA' })).rejects.toMatchObject({
    cause: { constraint: 'cert_lookups_no_psa' },
  });
  expect(await db.select().from(certLookups)).toMatchObject([{ grader: 'CGC' }]);
});

it('asks once for each certificate, published ones first, and keeps the answer', async () => {
  const record = {
    year: '2018',
    brand: 'PANINI PRIZM',
    cardNumber: '280',
    player: 'LUKA DONCIC',
    variety: 'SILVER',
    grade: 'GEM MT 10',
  };
  const { asked, provider } = createGrader((cert) =>
    cert === '4000000002' ? { status: 'found', record } : NOT_FOUND,
  );
  await addItem('4000000001');
  await addItem('4000000002', { visibility: 'teaser' });
  await addItem('4000000002');
  await addItem('0000000003', { grader: 'BGS' });
  await addItem(null); // a slab without its number
  await addItem(null, { grader: null, grade: null });
  await check(provider);
  await check(provider);
  expect(asked).toEqual(['4000000002', '4000000001']);
  const answers = await db.select().from(certLookups).orderBy(certLookups.certNumber);
  expect(answers).toMatchObject([
    { certNumber: '4000000001', status: 'not_found', record: null },
    { certNumber: '4000000002', status: 'found', record },
  ]);
});

it('stays under the limit of a day, also with several workers', async () => {
  const { asked, provider } = createGrader();
  for (let index = 0; index < 12; index += 1) await addItem(`400000${1_000 + index}`);
  await Promise.all([check(provider, 5), check(provider, 5), check(provider, 5)]);
  expect(asked).toHaveLength(5);
  await check(provider, 5);
  expect(asked).toHaveLength(5);
  await inventory.database.query(`update app.grader_calls set day = day - 1`); // the next day
  await check(provider, 5);
  expect(asked).toHaveLength(10);
  await check(provider, 0);
  expect(asked).toHaveLength(10);
});

it('keeps nothing when the grader gives no clear answer', async () => {
  const { provider } = createGrader(() => {
    throw new Error('down');
  });
  await addItem('4000000001');
  await expect(check(provider)).rejects.toThrow('down');
  expect(await db.$count(certLookups)).toBe(0);
});
