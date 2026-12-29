import { randomUUID } from 'node:crypto';

import { changeRequests } from '@app/db';

import { admins, type Route, type Scene } from '../permission-table.ts';

/** What another admin wants to be different. */
async function addChange({ api }: Scene) {
  const { id: madeBy } = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  const changeId = randomUUID();
  await api.db
    .insert(changeRequests)
    .values({ id: changeId, madeBy, text: 'A larger button', place: 'both' });
  return { changeId };
}

export const rows: Record<string, Route> = {
  'GET /v1/admin/business': { query: '?days=7&zone=America/Chicago', expected: admins(200) },
  'GET /v1/admin/operations': { expected: admins(200) },
  'POST /v1/admin/people/search': { body: { q: 'pat' }, expected: admins(200) },
  'GET /v1/admin/changes': { expected: admins(200) },
  'POST /v1/admin/changes': {
    body: { clientId: randomUUID(), text: 'A larger button', place: 'phone' },
    expected: admins(201),
  },
  'PATCH /v1/admin/changes/{changeId}': {
    params: addChange,
    body: { state: 'live', version: '1.2.0', answer: 'It is larger now' },
    expected: admins(200),
  },
  'DELETE /v1/admin/changes/{changeId}': { params: addChange, expected: admins(204) },
};
