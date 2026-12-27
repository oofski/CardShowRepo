import { readFile } from 'node:fs/promises';

import { beforeEach, expect, it } from 'vitest';

import { describeRoutes } from '../scripts/client.ts';

interface Document {
  paths: Record<string, Record<string, { requestBody?: object }>>;
  components: { schemas: Record<string, { properties: Record<string, object> }> };
}
let api: Document;
let kept: string;
const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

beforeEach(async () => {
  api = JSON.parse(await read('../../api/openapi.json')) as Document;
  kept = await read('../src/api/schema.ts');
});

it('has the types of the API as it is now', () => {
  expect(describeRoutes(api)).toBe(kept);
});

// `npm run client:check` compares the two texts.
it('notices a field that goes, a new one and a route that goes', () => {
  const { properties } = api.components.schemas['Item'] ?? { properties: {} };
  const { serial, ...others } = properties;
  expect(serial).toBeDefined();
  api.components.schemas['Item'] = { ...api.components.schemas['Item'], properties: others };
  expect(describeRoutes(api)).not.toBe(kept);

  others['serial'] = { ...serial };
  others['shelf'] = { type: 'string' };
  api.components.schemas['Item'].properties = others;
  expect(describeRoutes(api)).toContain('shelf?: string;');

  delete api.paths['/v1/items/{itemId}/mark-sold'];
  expect(describeRoutes(api)).not.toContain('mark-sold');
});

it('stops at what it does not know, and never guesses a type', () => {
  api.components.schemas['Strange'] = { properties: { x: { not: { type: 'string' } } } };
  expect(() => describeRoutes(api)).toThrow('not');
});
