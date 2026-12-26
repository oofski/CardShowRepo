import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { ROUTES } from './permission-routes.ts';
import {
  contentsOf,
  createScene,
  outcomeOf,
  prepare,
  removeAll,
  type Role,
  ROLES,
} from './permission-table.ts';
import { startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
});
afterAll(() => api.close());

const BEGINS_SOMETHING = [
  'POST /v1/me/payment-methods',
  'POST /v1/bids',
  'POST /v1/bids/{bidId}/accept',
  'POST /v1/subscriptions',
];

it.each(BEGINS_SOMETHING)(
  '%s is refused while payments are off, and changes nothing',
  async (operation) => {
    const route = ROUTES[operation];
    if (route === undefined) throw new Error('No such route');
    await removeAll(api);
    for (const role of Object.keys(ROLES) as Role[]) {
      const scene = await createScene(api);
      const caller = await ROLES[role](scene);
      const { method, url, body } = await prepare(scene, operation, route, caller);
      const before = await contentsOf(api);
      api.payments.isOn = false;
      const answer = outcomeOf(await api.call(caller, method, url, body));
      api.payments.isOn = true;
      expect([role, await contentsOf(api)]).toEqual([role, before]);
      // Whoever may not do it at all does not learn anything about payments.
      const expected = route.expected[role];
      const mayNot = /^40[13] /.test(String(expected));
      expect([role, answer]).toEqual([role, mayNot ? expected : '409 payments_off']);
      if (typeof expected !== 'number') continue;
      expect(outcomeOf(await api.call(caller, method, url, body))).toBe(expected);
    }
    expect(api.reportError).not.toHaveBeenCalled();
  },
);

it('says so before it looks at what was sent', async () => {
  const person = await api.addPerson();
  api.payments.isOn = false;
  expect(outcomeOf(await api.call(person, 'POST', '/v1/bids', { nonsense: true }))).toBe(
    '409 payments_off',
  );
  api.payments.isOn = true;
});
