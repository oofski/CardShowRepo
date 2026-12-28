import { randomUUID } from 'node:crypto';

import { findSecrets } from '@app/db/testing';
import { expect, test } from 'vitest';

test('a private number is found where it is a value, and never as a part of something else', () => {
  const found = (text: string) => findSecrets(text, ['1237', 'Main St']);
  for (const text of [
    '{"costCents":1237}',
    '{"cost":"1237","x":1}',
    '"line": "Dallas 1237"',
    '$1237.00',
    'cost=1237',
  ]) {
    expect([text, found(text)]).toEqual([text, ['1237']]);
  }
  for (const text of [
    '44e8d88a-1237-479f-85d8-ecaad55d516c', // an id
    '44E8D88A-1237-479F-85D8-ECAAD55D516C',
    'u_59a53354_1237', // a name of the tests
    '{"time":1798412370000}',
    'a1237b',
    '12.1237e8',
  ]) {
    expect([text, found(text)]).toEqual([text, []]);
  }
  expect(found('{"line1":"1 Main Street"}')).toEqual(['Main St']);
  // A whole id is still looked for as it is.
  const id = randomUUID();
  expect(findSecrets(`{"id":"${id}"}`, [id, randomUUID()])).toEqual([id]);
});
