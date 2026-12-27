import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  type ApiDocument,
  checkContract,
  checkCopy,
  findBreaks,
  refuseFreeze,
} from '../src/contract.ts';

const text = readFileSync(new URL('../openapi.json', import.meta.url), 'utf8');
const read = () => JSON.parse(text) as ApiDocument;

type Schema = ApiDocument['components']['schemas'][string];
function there<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('The API has changed. Take another example');
  return value;
}
/** The parts of a document that the cases change. */
function partsOf(api: ApiDocument) {
  const operation = (name: string) => {
    const [method = '', path = ''] = name.split(' ');
    return there(api.paths[`/v1${path}`]?.[method.toLowerCase()]);
  };
  const schema = (name: string) => there(api.components.schemas[name]);
  return {
    paths: api.paths,
    info: api.info,
    operation,
    schema,
    /** A field of a named schema. */
    field: (name: string, field: string) => there(schema(name).properties?.[field]),
    body: (name: string) => there(operation(name).requestBody?.content['application/json']).schema,
    answer: (name: string, status = '200') =>
      there(operation(name).responses[status]?.content?.['application/json']).schema,
    query: (name: string, parameter: string) =>
      there(operation(name).parameters?.find((one) => one.name === parameter)).schema,
  };
}
type Parts = ReturnType<typeof partsOf>;
const drop = (list: string[] | undefined, value: string) => {
  const at = there(list).indexOf(value);
  if (at < 0) throw new Error(`There is no ${value}`);
  list?.splice(at, 1);
};
const TEXT: Schema = { type: 'string' };
/** As Zod writes it. What is said about the field itself stands next to the kinds. */
const makeNullable = (field: Schema) => {
  const { default: usual, ...kind } = structuredClone(field);
  for (const word of Object.keys(field)) delete field[word];
  Object.assign(field, {
    anyOf: [kind, { type: 'null' }],
    ...(usual !== undefined && { default: usual }),
  });
};

const BREAKS: [what: string, change: (now: Parts) => void, says: string][] = [
  ['a path is gone', ({ paths }) => delete paths['/v1/feed'], 'GET /v1/feed: is gone'],
  ['a method is gone', ({ paths }) => delete paths['/v1/me']?.['patch'], 'PATCH /v1/me: is gone'],
  [
    'a field of an answer is gone',
    ({ schema }) => delete schema('Me').properties?.['phone'],
    'GET /v1/me: 200/phone is gone',
  ],
  [
    'a field of an answer can be missing',
    ({ schema }) => drop(schema('Me').required, 'phone'),
    'GET /v1/me: 200/phone can be missing',
  ],
  [
    'a field of an answer can be null',
    ({ field }) => (field('Me', 'isAdmin').type = ['boolean', 'null']),
    'GET /v1/me: 200/isAdmin can be null',
  ],
  [
    'a list in an answer can be null',
    ({ schema, field }) => {
      const sellers = { anyOf: [field('Me', 'sellers'), { type: 'null' }] };
      Object.assign(there(schema('Me').properties), { sellers });
    },
    'GET /v1/me: 200/sellers can be null',
  ],
  [
    'a field is gone from something that can be null',
    ({ schema }) => delete schema('Card').properties?.['player'],
    'GET /v1/items/{itemId}: 200/card/player is gone',
  ],
  [
    'a field of an answer has another type',
    ({ field }) => (field('Me', 'verificationLevel').type = 'string'),
    'GET /v1/me: 200/verificationLevel can be string',
  ],
  [
    'an answer has a new value',
    ({ field }) => there(field('SellerMembership', 'plan').enum).push('gold'),
    'GET /v1/me: 200/sellers[]/plan can be gold',
  ],
  [
    'an answer has any value in place of a fixed list',
    ({ field }) => delete field('SellerMembership', 'plan').enum,
    'GET /v1/me: 200/sellers[]/plan can be any value',
  ],
  [
    'a list in an answer is of something else',
    ({ field }) => (field('Me', 'sellers').items = TEXT),
    'GET /v1/me: 200/sellers[] can be string',
  ],
  [
    'nobody knows any more what is in a list',
    ({ field }) => delete field('Me', 'sellers').items,
    'GET /v1/me: 200/sellers has another kind of items',
  ],
  [
    'a field without a fixed name has another type',
    ({ answer }) => {
      const { properties } = answer('POST /items/{itemId}/photos', '201');
      const headers = there(there(properties)['upload']?.properties?.['headers']);
      headers.additionalProperties = { type: 'integer' };
    },
    'POST /v1/items/{itemId}/photos: 201/upload/headers/* can be integer',
  ],
  [
    'a field of an answer has another format',
    ({ field }) => (field('Me', 'createdAt')['format'] = 'date'),
    'GET /v1/me: 200/createdAt has another format',
  ],
  [
    'a body has a new field that it needs',
    ({ body }) => {
      const { properties, required } = body('PATCH /me');
      Object.assign(there(properties), { nickname: TEXT });
      there(required).push('nickname');
    },
    'PATCH /v1/me: body/nickname is required',
  ],
  [
    'a body does not take a field any more',
    ({ body }) => delete body('POST /scan/upc').properties?.['format'],
    'POST /v1/scan/upc: body/format is gone',
  ],
  [
    'a body needs a field that could be left out',
    ({ body }) => there(body('POST /scan/cert').required).push('grader'),
    'POST /v1/scan/cert: body/grader is required',
  ],
  [
    'a body has to be there',
    ({ operation }) =>
      (there(operation('POST /offers/{offerId}/accept').requestBody).required = true),
    'POST /v1/offers/{offerId}/accept: needs a body',
  ],
  [
    'a body does not take more fields than it names',
    ({ body }) => (body('POST /seller/invites').additionalProperties = false),
    'POST /v1/seller/invites: body has other rules for more fields',
  ],
  [
    'a body does not take one of several kinds',
    ({ body }) => there(body('POST /notifications/read').anyOf).pop(),
    'POST /v1/notifications/read: body/all is gone',
  ],
  [
    'a text can only be shorter',
    ({ body }) => (there(body('PATCH /me').properties?.['displayName'])['maxLength'] = 30),
    'PATCH /v1/me: body/displayName has a narrower maxLength',
  ],
  [
    'a text has to be longer',
    ({ body }) => (there(body('PATCH /me').properties?.['displayName'])['minLength'] = 2),
    'PATCH /v1/me: body/displayName has a narrower minLength',
  ],
  [
    'a body does not take a value any more',
    ({ body }) => drop(body('POST /scan/cert').properties?.['grader']?.enum as string[], 'TAG'),
    'POST /v1/scan/cert: body/grader takes no TAG',
  ],
  [
    'a body takes only some values',
    ({ body }) => (there(body('POST /scan/upc').properties?.['format']).enum = ['upc_a']),
    'POST /v1/scan/upc: body/format takes only some values',
  ],
  [
    'a body means something else when a choice is left out',
    ({ body }) => (there(body('POST /wants').properties?.['maxPriceCents'])['default'] = 100),
    'POST /v1/wants: body/maxPriceCents has another default',
  ],
  [
    'a text has one more rule',
    ({ body }) => {
      const note = there(body('POST /sales/{saleId}/dispute').properties?.['note']);
      there(note.allOf).push({ pattern: '^A' });
    },
    'POST /v1/sales/{saleId}/dispute: body/note has another allOf',
  ],
  [
    'one of several rules for a text is another',
    ({ body }) => {
      const note = there(body('POST /sales/{saleId}/dispute').properties?.['note']);
      there(note.allOf?.[1])['pattern'] = '^A';
    },
    'POST /v1/sales/{saleId}/dispute: body/note[1] has another pattern',
  ],
  [
    'a text has another pattern',
    ({ body }) => (there(body('POST /me').properties?.['handle'])['pattern'] = '^[a-z]{3,20}$'),
    'POST /v1/me: body/handle has another pattern',
  ],
  [
    'a word that nobody has thought of is new',
    ({ body }) => (there(body('POST /items/bulk').properties?.['itemIds'])['uniqueItems'] = true),
    'POST /v1/items/bulk: body/itemIds has another uniqueItems',
  ],
  [
    'a query needs something new',
    ({ operation }) => {
      const one = { in: 'query', name: 'near', required: true, schema: TEXT };
      there(operation('GET /feed').parameters).push(one);
    },
    'GET /v1/feed: query near is required',
  ],
  [
    'a query does not take something any more',
    ({ operation }) => {
      const { parameters } = operation('GET /listings');
      there(parameters).splice(
        there(parameters).findIndex(({ name }) => name === 'rookie'),
        1,
      );
    },
    'GET /v1/listings: query rookie is gone',
  ],
  [
    'a query means something else when it is left out',
    ({ query }) => (query('GET /cards', 'limit')['default'] = 10),
    'GET /v1/cards: query limit has another default',
  ],
  [
    'a query takes null, and means something else when it is left out',
    ({ query }) => {
      const limit = query('GET /cards', 'limit');
      makeNullable(limit);
      limit['default'] = 10;
    },
    'GET /v1/cards: query limit has another default',
  ],
  [
    'a number has to be over 1',
    ({ body }) =>
      (there(body('PATCH /items/{itemId}').properties?.['version'])['exclusiveMinimum'] = 1),
    'PATCH /v1/items/{itemId}: body/version has a narrower minimum',
  ],
  [
    'a number that could be 0 has to be over 0',
    ({ body }) => {
      const price = there(body('POST /items/{itemId}/mark-sold').properties?.['priceCents']);
      delete price['minimum'];
      price['exclusiveMinimum'] = 0;
    },
    'POST /v1/items/{itemId}/mark-sold: body/priceCents has a narrower minimum',
  ],
  [
    'a page can only be smaller',
    ({ query }) => (query('GET /cards', 'limit')['maximum'] = 20),
    'GET /v1/cards: query limit has a narrower maximum',
  ],
  [
    'a route needs a sign-in',
    ({ operation }) => (operation('GET /feed').security = [{ bearerAuth: [] }]),
    'GET /v1/feed: needs a sign-in',
  ],
  [
    'a route is for fewer people',
    ({ operation }) => (operation('GET /me')['x-who'] = 'admin'),
    'GET /v1/me: is for admin, and was for account',
  ],
  [
    'a route needs a higher level',
    ({ operation }) => (operation('POST /seller')['x-who'] = 'account, level 2'),
    'POST /v1/seller: is for account, level 2, and was for account, level 1',
  ],
  [
    'success has another status',
    ({ operation }) => {
      const { responses } = operation('POST /offers/{offerId}/accept');
      Object.assign(responses, { 201: responses['200'] });
      delete responses['200'];
    },
    'POST /v1/offers/{offerId}/accept: 200 is gone',
  ],
  [
    'a refusal has another code',
    ({ operation }) => {
      const route = operation('POST /me');
      route.description = there(route.description).replaceAll('handle_taken', 'handle_used');
    },
    'POST /v1/me: handle_taken is not in the text any more',
  ],
  [
    'a refusal of all routes has another code',
    ({ info }) =>
      (info.description = info.description.replaceAll('too_many_requests', 'slow_down')),
    'every route: too_many_requests is not in the text any more',
  ],
  [
    'a file has another type',
    ({ operation }) => {
      const { content } = there(operation('POST /items/import').requestBody);
      Object.assign(content, { 'text/plain': content['text/csv'] });
      delete content['text/csv'];
    },
    'POST /v1/items/import: body is not text/csv any more',
  ],
];

/** wayBack: what the check says when somebody takes the change back later, and it is a break then. */
const HARMLESS: [what: string, change: (now: Parts) => void, wayBack?: string][] = [
  ['a new path', ({ paths }) => Object.assign(paths, { '/v1/new': paths['/v1/feed'] })],
  [
    'a new field in an answer',
    ({ schema }) => {
      Object.assign(there(schema('Me').properties), { nickname: TEXT });
      there(schema('Me').required).push('nickname');
    },
  ],
  [
    'a new field in something that can be null',
    ({ answer }) => {
      const [record] = there(answer('POST /scan/cert').properties?.['record']?.anyOf);
      Object.assign(there(record?.properties), { nickname: TEXT });
    },
  ],
  [
    'an answer that has a value less',
    ({ field }) => drop(field('SellerMembership', 'plan').enum as string[], 'corporate'),
  ],
  [
    'a new field in a body that can be left out',
    ({ body }) => Object.assign(there(body('PATCH /me').properties), { nickname: TEXT }),
  ],
  [
    'a field in a body that can be left out now',
    ({ body }) => drop(body('PATCH /me').required, 'displayName'),
  ],
  [
    'a query that takes something new',
    ({ operation }) =>
      there(operation('GET /feed').parameters).push({ in: 'query', name: 'near', schema: TEXT }),
  ],
  [
    'a text that can be longer',
    ({ body }) => (there(body('PATCH /me').properties?.['displayName'])['maxLength'] = 80),
  ],
  [
    'an answer that is never so large',
    ({ field }) => (field('Me', 'verificationLevel')['maximum'] = 2),
  ],
  [
    'a body that takes broken numbers too',
    ({ body }) =>
      (there(body('POST /items/{itemId}/mark-sold').properties?.['priceCents']).type = 'number'),
  ],
  [
    'a text without a pattern',
    ({ body }) => delete there(body('POST /shows').properties?.['name'])['pattern'],
  ],
  [
    'a body that takes a new value',
    ({ body }) => there(body('POST /scan/cert').properties?.['grader']?.enum).push('ISA'),
  ],
  [
    'a body that takes null',
    ({ body }) => (there(body('POST /scan/cert').properties?.['grader']).type = ['string', 'null']),
  ],
  [
    'a body that takes null for an id',
    ({ body }) => makeNullable(there(body('POST /follows').properties?.['itemId'])),
    'POST /v1/follows: body/itemId takes no null',
  ],
  [
    'a body that takes null for a time',
    ({ body }) =>
      makeNullable(there(body('POST /items/{itemId}/mark-sold').properties?.['soldAt'])),
    'POST /v1/items/{itemId}/mark-sold: body/soldAt takes no null',
  ],
  [
    'a query that takes null and still means the same when it is left out',
    ({ query }) => makeNullable(query('GET /cards', 'limit')),
    'GET /v1/cards: query limit takes no null',
  ],
  [
    'an answer that is never null any more',
    ({ field }) => {
      const dueAt = field('Sale', 'dueAt');
      Object.assign(dueAt, there(dueAt.anyOf)[0]);
      delete dueAt.anyOf;
    },
    '/dueAt can be null',
  ],
  [
    'a number that had to be over 0 and can be 0',
    ({ body }) => {
      const version = there(body('PATCH /items/{itemId}').properties?.['version']);
      delete version['exclusiveMinimum'];
      version['minimum'] = 0;
    },
    'PATCH /v1/items/{itemId}: body/version has a narrower minimum',
  ],
  [
    'a whole number over 0 that has to be 1 or more',
    ({ body }) => {
      const version = there(body('PATCH /items/{itemId}').properties?.['version']);
      delete version['exclusiveMinimum'];
      version['minimum'] = 1;
    },
  ],
  [
    'an id that can be any text',
    ({ body }) => {
      const itemId = there(body('POST /follows').properties?.['itemId']);
      delete itemId['format'];
      delete itemId['pattern'];
    },
    'POST /v1/follows: body/itemId has another format',
  ],
  [
    'a field that is better left out from now on',
    ({ body }) => (there(body('PATCH /me').properties?.['displayName'])['deprecated'] = true),
  ],
  ['an example for a field', ({ field }) => (field('Me', 'handle')['examples'] = ['dallas_cards'])],
  [
    'other words for people',
    ({ operation, field }) => {
      const route = operation('POST /me');
      route.description = `New words. ${route.description}`;
      field('Me', 'id')['description'] = 'New words';
    },
  ],
  [
    'a refusal that all routes have now',
    ({ operation, info }) => {
      const route = operation('POST /me');
      route.description = there(route.description).replaceAll('handle_taken', '');
      info.description += '\n- 409 handle_taken: choose another one.';
    },
  ],
  [
    'a new refusal',
    ({ operation }) => {
      const { responses } = operation('GET /feed');
      Object.assign(responses, { 409: responses['400'] });
    },
  ],
  [
    'a route that needs no sign-in any more',
    ({ operation }) => {
      const route = operation('GET /shows/{showId}/roster');
      delete route.security;
      route['x-who'] = 'anyone';
    },
  ],
  [
    'a route that needs a lower level',
    ({ operation }) => (operation('POST /seller')['x-who'] = 'account'),
  ],
  [
    'a schema that lost its name',
    ({ operation, schema }) => {
      const answer = there(operation('GET /me').responses['200']?.content?.['application/json']);
      answer.schema = structuredClone(schema('Me'));
    },
  ],
];

it('finds nothing in the same document', () => {
  expect(findBreaks(read(), read())).toEqual([]);
});

it.each(BREAKS)('finds that %s', (_, change, says) => {
  const now = read();
  change(partsOf(now));
  expect(findBreaks(read(), now)).toContain(says);
});

it.each(HARMLESS)('accepts %s', (_, change) => {
  const now = read();
  change(partsOf(now));
  expect(now).not.toEqual(read());
  expect(findBreaks(read(), now)).toEqual([]);
});

it.each(HARMLESS.flatMap(([what, change, says]) => (says ? [[what, change, says] as const] : [])))(
  'finds the way back of %s',
  (_, change, says) => {
    const before = read();
    change(partsOf(before));
    expect(findBreaks(before, read())).toContainEqual(expect.stringContaining(says));
  },
);

describe('the frozen copy', () => {
  const IS_HIGHER =
    'apps/api/contract.json has a higher version than apps/api/src/app.ts. Only npm run openapi:freeze writes it';
  const FIRST_NUMBER = 'A break needs a new first number of the version, such as 2.0.0 after 1.4.0';
  const versioned = (version: string) => {
    const api = read();
    api.info.version = version;
    return api;
  };
  const broken = (version: string) => {
    const api = versioned(version);
    delete api.paths['/v1/feed'];
    return api;
  };

  it('has to be there from version 1.0.0 on', () => {
    expect(checkContract(undefined, versioned('0.9.0'))).toEqual([]);
    expect(checkContract(undefined, versioned('1.0.0'))).toEqual([
      'apps/api/contract.json is gone. Bring it back from git',
    ]);
  });

  it('is what each change is compared with', () => {
    const frozen = versioned('1.0.0');
    expect(checkContract(frozen, frozen)).toEqual([]);
    for (const version of ['1.0.0', '1.1.0', '2.0.0']) {
      expect(checkContract(frozen, broken(version))).toEqual(['GET /v1/feed: is gone']);
    }
    expect(checkContract(frozen, broken('0.9.0'))).toEqual([IS_HIGHER, 'GET /v1/feed: is gone']);
  });

  it('never has a higher version than the API', () => {
    const frozen = versioned('1.10.0');
    expect(checkContract(frozen, versioned('1.9.0'))).toEqual([IS_HIGHER]);
    expect(checkContract(frozen, versioned('1.11.0'))).toEqual([]);
  });

  it('can only be replaced with a new version, and only a person can accept a break', () => {
    const [frozen, more] = [versioned('1.0.0'), versioned('1.1.0')];
    const changed = versioned('1.0.0');
    changed.info.description += ' More words';
    const tries = [
      refuseFreeze(undefined, versioned('0.9.0'), true),
      refuseFreeze(undefined, frozen, false),
      refuseFreeze(frozen, versioned('1.0.0'), false), // nothing has changed
      refuseFreeze(frozen, changed, true),
      refuseFreeze(frozen, more, false),
      refuseFreeze(frozen, broken('2.0.0'), false),
      refuseFreeze(frozen, broken('2.0.0'), true),
      refuseFreeze(frozen, broken('1.1.0'), true),
    ];
    expect(tries).toEqual([
      ['Set the version in apps/api/src/app.ts to 1.0.0 first'],
      [],
      [],
      ['Give it a new version in apps/api/src/app.ts first'],
      [],
      ['GET /v1/feed: is gone'],
      [],
      ['GET /v1/feed: is gone', FIRST_NUMBER],
    ]);
  });

  it('needs a higher version for each change, and a new first number for a break', () => {
    const [frozen, NEW] = [
      versioned('1.9.0'),
      'Give it a new version in apps/api/src/app.ts first',
    ];
    const tries = [
      checkCopy(undefined, undefined),
      checkCopy(undefined, frozen),
      checkCopy(frozen, versioned('1.9.0')),
      checkCopy(frozen, versioned('1.10.0')),
      checkCopy(frozen, broken('2.0.0')),
      checkCopy(frozen, undefined),
      checkCopy(frozen, broken('1.9.0')),
      checkCopy(frozen, versioned('1.8.9')),
      checkCopy(frozen, broken('1.10.0')),
      checkCopy(versioned('10.0.0'), broken('9.9.9')),
    ];
    expect(tries).toEqual([
      ...Array.from({ length: 5 }, () => []),
      ['It is gone. Bring it back from git'],
      [NEW],
      [NEW],
      ['GET /v1/feed: is gone', FIRST_NUMBER],
      [NEW],
    ]);
  });
});
