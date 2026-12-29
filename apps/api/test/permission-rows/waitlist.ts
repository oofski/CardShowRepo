import { randomUUID } from 'node:crypto';

import { waitlist } from '@app/db';

import { admins, everyone, type Route, type Scene } from '../permission-table.ts';

const YES = { sells: true, buys: false, runsShows: false };
async function addPerson({ api }: Scene) {
  const email = `${randomUUID()}@example.com`;
  await api.db.insert(waitlist).values({ email, ...YES });
  return { email };
}

export const rows: Record<string, Route> = {
  'POST /v1/waitlist': { body: { email: 'pat@example.com', ...YES }, expected: everyone(204) },
  'GET /v1/admin/waitlist': { expected: admins(200) },
  'POST /v1/admin/waitlist/search': { body: { q: 'pat@example.com' }, expected: admins(200) },
  'POST /v1/admin/waitlist/file': { expected: admins(200) },
  'POST /v1/admin/waitlist/removal': { body: addPerson, expected: admins(200) },
};
