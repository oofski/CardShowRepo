import { admins, type Route } from '../permission-table.ts';

export const rows: Record<string, Route> = {
  'GET /v1/admin/testing': { expected: admins(200) },
  // The API of the table has no test world. What it does with one is in test-world-shop.test.ts.
  'POST /v1/admin/testing': { expected: { ...admins(200), admin: '409 testing_off' } },
};
