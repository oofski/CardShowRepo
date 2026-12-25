import { certLookups, type Database, type items } from '@app/db';
import type { CertAnswer, GraderProvider } from '@app/providers';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';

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
  inventory.addItem({ certNumber, ...values });
const NOT_FOUND: CertAnswer = { status: 'not_found', record: null };

/** A grader that notes what it is asked. */
function createGrader(answer: (certNumber: string) => CertAnswer = () => NOT_FOUND) {
  const asked: string[] = [];
  const provider: GraderProvider = {
    grader: 'PSA',
    lookUp: async (certNumber) => {
      asked.push(certNumber);
      return answer(certNumber);
    },
  };
  return { asked, provider };
}
const check = (provider: GraderProvider, callsPerDay = 100) =>
  checkCerts(pool, [provider], callsPerDay, new AbortController().signal);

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
    cert === '00000002' ? { status: 'found', record } : NOT_FOUND,
  );
  await addItem('00000001');
  await addItem('00000002', { visibility: 'teaser' });
  await addItem('00000002');
  await addItem('0000000003', { grader: 'BGS' });
  await addItem(null); // a slab without its number
  await addItem(null, { grader: null, grade: null });
  await check(provider);
  await check(provider);
  expect(asked).toEqual(['00000002', '00000001']);
  const answers = await db.select().from(certLookups).orderBy(certLookups.certNumber);
  expect(answers).toMatchObject([
    { certNumber: '00000001', status: 'not_found', record: null },
    { certNumber: '00000002', status: 'found', record },
  ]);
});

it('stays under the limit of a day, also with several workers', async () => {
  const { asked, provider } = createGrader();
  for (let index = 0; index < 12; index += 1) await addItem(`1000000${index}`.slice(-8));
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
  await addItem('00000001');
  await expect(check(provider)).rejects.toThrow('down');
  expect(await db.$count(certLookups)).toBe(0);
});
