import { expect, it } from 'vitest';

import { REMOVED_MESSAGE, safeMessage, safeType } from '../src/index.ts';

it.each([
  "Cannot read properties of undefined (reading 'id')",
  "Cannot set properties of null (setting 'price_cents')",
  'e.t.map is not a function',
  "undefined is not an object (evaluating 'e.price.cents')",
])('lets a wording of the engine pass: %s', (message) => {
  expect(safeMessage(message)).toBe(message);
});

it.each([
  undefined,
  'Failed query: select * from app.users where email = $1\nparams: jordan@example.com',
  `Unexpected token 'j', "jordan@exa"... is not valid JSON`,
  'undefined is not an object (evaluating \'e["jordan@example.com"]\')',
  "Cannot read properties of undefined (reading 'id') for jordan@example.com",
])('removes everything else: %s', (message) => {
  expect(safeMessage(message)).toBe(REMOVED_MESSAGE);
});

it('takes no free text for the name of an error', () => {
  expect(safeType('TypeError')).toBe('TypeError');
  expect(safeType('Jordan Lee')).toBe('Error');
  expect(safeType(undefined)).toBe('Error');
});
