import { isDeepStrictEqual } from 'node:util';

type Side = 'request' | 'answer';

/** What we compare of a JSON schema. A word that we do not know has to stay as it is. */
interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: boolean | Schema;
  prefixItems?: Schema[];
  [word: string]: unknown;
}
type Content = Record<string, { schema: Schema }>;
interface Parameter {
  in: string;
  name: string;
  required?: boolean;
  schema: Schema;
}
interface Operation {
  description?: string;
  'x-who'?: string;
  security?: unknown[];
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content: Content };
  responses: Record<string, { content?: Content }>;
}
export interface ApiDocument {
  info: { version: string; description: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

/** 1: a lower number takes less. -1: a higher one does. And the word for a limit that is itself not taken. */
const LIMITS: [word: string, sign: 1 | -1, before?: string][] = [
  ['maximum', 1, 'exclusiveMaximum'],
  ['minimum', -1, 'exclusiveMinimum'],
  ['maxLength', 1],
  ['minLength', -1],
  ['maxItems', 1],
  ['minItems', -1],
];
/** All that compareSchemas() looks at by name, and words for people. */
const KNOWN = new Set([
  ...LIMITS.flatMap(([word, , before = word]) => [word, before]),
  '$ref',
  'type',
  'enum',
  'const',
  'anyOf',
  'oneOf',
  'allOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'prefixItems',
  'description',
  'deprecated',
  'examples',
  'readOnly',
]);
/** Without them a request may have more than before. */
const RULES = new Set(['format', 'pattern']);

/**
 * What would break an app that was built with the frozen document and that people have on their phones. A request may
 * need less than before and an answer may have more fields, but not the other way round. A new value in a fixed list of
 * an answer is a break too, because the app would not know what to show.
 */
export function findBreaks(frozen: ApiDocument, now: ApiDocument): string[] {
  const breaks = lostCodes(frozen.info.description, now.info.description).map(
    (what) => `every route: ${what}`,
  );
  for (const [path, operations] of Object.entries(frozen.paths)) {
    for (const [method, old] of Object.entries(operations)) {
      const next = now.paths[path]?.[method];
      const found = next === undefined ? ['is gone'] : compareOperations(old, next);
      breaks.push(...found.map((what) => `${method.toUpperCase()} ${path}: ${what}`));
    }
  }
  return breaks;

  function compareOperations(old: Operation, next: Operation): string[] {
    const { requestBody: oldBody, responses: oldAnswers } = old;
    const { requestBody: nextBody, responses: nextAnswers } = next;
    const found = [
      ...compareAccess(old, next),
      ...lostCodes(old.description, `${next.description} ${now.info.description}`),
      ...compareParameters(old.parameters, next.parameters),
    ];
    if (nextBody?.required && !oldBody?.required) found.push('needs a body');
    found.push(...compareContent(oldBody?.content, nextBody?.content, 'request', 'body'));
    for (const status of Object.keys({ ...oldAnswers, ...nextAnswers })) {
      const [was, is] = [oldAnswers[status], nextAnswers[status]];
      if (was !== undefined && is !== undefined) {
        found.push(...compareContent(was.content, is.content, 'answer', status));
      } else if (status.startsWith('2')) found.push(`${status} is ${was ? 'gone' : 'new'}`);
    }
    return found;
  }

  function compareParameters(old: Parameter[] = [], next: Parameter[] = []): string[] {
    const nameOf = (one: Parameter) => `${one.in} ${one.name}`;
    const before = new Map(old.map((one) => [nameOf(one), one]));
    const after = new Map(next.map((one) => [nameOf(one), one]));
    return [...new Set([...before.keys(), ...after.keys()])].flatMap((name) => {
      const [was, is] = [before.get(name), after.get(name)];
      if (is === undefined) return [`${name} is gone`];
      const needed = is.required && !was?.required ? [`${name} is required`] : [];
      return was ? [...needed, ...compareSchemas(was.schema, is.schema, 'request', name)] : needed;
    });
  }

  function compareContent(old: Content = {}, next: Content = {}, side: Side, at: string): string[] {
    return Object.entries(old).flatMap(([type, { schema }]) => {
      const is = next[type];
      return is ? compareSchemas(schema, is.schema, side, at) : [`${at} is not ${type} any more`];
    });
  }

  function compareSchemas(oldNode: Schema, nextNode: Schema, side: Side, at: string): string[] {
    const isRequest = side === 'request';
    const [old, next] = [resolve(frozen, oldNode), resolve(now, nextNode)];
    const compare = (was: Schema, is: Schema, name = '') =>
      compareSchemas(was, is, side, at + name);

    const found: string[] = [];
    const say = (what: string, field = '') => found.push(`${at}${field} ${what}`);

    // When only one of the two is a list of kinds, such as an id that can be null now, its rules stand in the kinds,
    // which are compared below. Only the default is still next to them.
    const isOneList = kindsOf(old).length > 1 !== kindsOf(next).length > 1;
    const words = isOneList ? ['default'] : [...Object.keys(old), ...Object.keys(next)];
    for (const word of new Set(words)) {
      const isLooser = isRequest ? RULES.has(word) && !(word in next) : word === 'pattern';
      if (KNOWN.has(word) || isLooser || isDeepStrictEqual(old[word], next[word])) continue;
      say(`has another ${word}`);
    }

    const [oldKinds, nextKinds] = [kindsOf(old), kindsOf(next)];
    if (oldKinds.length > 1 || nextKinds.length > 1) {
      // Whoever reads has to understand all that the other side can send.
      const [sent, understood] = isRequest ? [oldKinds, nextKinds] : [nextKinds, oldKinds];
      for (const one of sent) {
        const tries = understood
          .map((other) => ({
            isAlike: nameOfKind(other) === nameOfKind(one),
            breaks: isRequest ? compare(one, other) : compare(other, one),
          }))
          .toSorted((a, b) => a.breaks.length - b.breaks.length);
        if (tries[0]?.breaks.length === 0) continue;
        const alike = tries.find(({ isAlike }) => isAlike); // then it says what is different
        if (alike !== undefined) found.push(...alike.breaks);
        else say(isRequest ? `takes no ${nameOfKind(one)}` : `can be ${nameOfKind(one)}`);
      }
      return found;
    }

    const [sent, understood] = isRequest ? [old, next] : [next, old];
    const types = typesOf(understood);
    for (const type of typesOf(sent)) {
      const fits =
        types.includes(type) ||
        types.includes('anything') ||
        (type === 'integer' && types.includes('number'));
      if (!fits) say(isRequest ? `takes no ${type}` : `can be ${type}`);
    }
    const [values, known] = [valuesOf(sent), valuesOf(understood)];
    if (known !== undefined) {
      if (values === undefined) say(isRequest ? 'takes only some values' : 'can be any value');
      for (const value of values ?? []) {
        if (!known.includes(value)) say(`${isRequest ? 'takes no' : 'can be'} ${String(value)}`);
      }
    }

    for (const limit of LIMITS) {
      if (isRequest && reachOf(next, limit) < reachOf(old, limit))
        say(`has a narrower ${limit[0]}`);
    }

    for (const [name, one] of Object.entries(old.properties ?? {})) {
      const is = next.properties?.[name];
      if (is === undefined) say('is gone', `/${name}`);
      else found.push(...compare(one, is, `/${name}`));
    }
    const [must, mustNow] = [old.required ?? [], next.required ?? []];
    if (isRequest) {
      for (const name of mustNow) if (!must.includes(name)) say('is required', `/${name}`);
    } else {
      for (const name of must) {
        if (next.properties?.[name] && !mustNow.includes(name)) say('can be missing', `/${name}`);
      }
    }
    const [others, othersNow] = [
      old.additionalProperties ?? true,
      next.additionalProperties ?? true,
    ];
    if (typeof others === 'object' && typeof othersNow === 'object') {
      found.push(...compare(others, othersNow, '/*'));
    } else if (isRequest ? others !== false && othersNow !== true : typeof others === 'object') {
      say('has other rules for more fields');
    }

    if (typeof old.items === 'object' && typeof next.items === 'object') {
      found.push(...compare(old.items, next.items, '[]'));
    } else if (!isDeepStrictEqual(old.items, next.items)) say('has another kind of items');
    for (const word of ['allOf', 'prefixItems'] as const) {
      const [parts, partsNow] = [old[word] ?? [], next[word] ?? []];
      if (parts.length !== partsNow.length) say(`has another ${word}`);
      for (const [index, part] of parts.entries()) {
        const is = partsNow[index];
        if (is !== undefined) found.push(...compare(part, is, `[${index}]`));
      }
    }
    return found;
  }
}

/** Before 1.0.0 everything can still change. From then on there has to be a frozen copy. */
const isFixed = ({ info }: ApiDocument) => !info.version.startsWith('0.');
const isNewer = ({ info }: ApiDocument, than: ApiDocument) =>
  info.version.localeCompare(than.info.version, 'en', { numeric: true }) > 0;

/** What is wrong with the document of today. undefined = there is no frozen copy. */
export function checkContract(frozen: ApiDocument | undefined, now: ApiDocument): string[] {
  if (frozen === undefined) {
    return isFixed(now) ? ['apps/api/contract.json is gone. Bring it back from git'] : [];
  }
  const breaks = findBreaks(frozen, now);
  if (!isNewer(frozen, now)) return breaks;
  // checkCopy() takes a new first number for an accepted break, and the API would still have its old version.
  const isHigher = 'apps/api/contract.json has a higher version than apps/api/src/app.ts';
  return [`${isHigher}. Only npm run openapi:freeze writes it`, ...breaks];
}

/** Why this frozen copy cannot take the place of the one before. undefined = there is none. */
export function checkCopy(before: ApiDocument | undefined, now: ApiDocument | undefined): string[] {
  if (before === undefined || isDeepStrictEqual(before, now)) return [];
  if (now === undefined) return ['It is gone. Bring it back from git'];
  if (!isNewer(now, before)) return ['Give it a new version in apps/api/src/app.ts first'];
  const [was, is] = [before.info.version, now.info.version];
  const breaks = Number.parseInt(is, 10) > Number.parseInt(was, 10) ? [] : findBreaks(before, now);
  if (breaks.length === 0) return [];
  return [...breaks, 'A break needs a new first number of the version, such as 2.0.0 after 1.4.0'];
}

/** Why the document of today cannot become the frozen copy. Whoever accepts breaks knows which apps are installed. */
export function refuseFreeze(
  frozen: ApiDocument | undefined,
  now: ApiDocument,
  acceptsBreaks: boolean,
): string[] {
  if (!isFixed(now)) return ['Set the version in apps/api/src/app.ts to 1.0.0 first'];
  const problems = checkCopy(frozen, now);
  if (problems.length > 0 || acceptsBreaks || frozen === undefined) return problems;
  return findBreaks(frozen, now);
}

/** Refusals have no schema: their codes are only in the text, and all but a few have a "_". */
function lostCodes(old = '', next = ''): string[] {
  const left = new Set(next.match(CODE));
  return [...new Set(old.match(CODE))]
    .filter((code) => !left.has(code))
    .map((code) => `${code} is not in the text any more`);
}
const CODE = /\b[a-z]+(?:_[a-z]+)+\b/g;

function compareAccess(old: Operation, next: Operation): string[] {
  if (next.security !== undefined && old.security === undefined) return ['needs a sign-in'];
  const [who, level = '0'] = (old['x-who'] ?? '').split(', level ');
  const [whoNow, levelNow = '0'] = (next['x-who'] ?? '').split(', level ');
  if (whoNow === 'anyone' || (whoNow === who && levelNow <= level)) return [];
  return [`is for ${next['x-who']}, and was for ${old['x-who']}`];
}

function resolve(document: ApiDocument, node: Schema): Schema {
  if (node.$ref === undefined) return node;
  const schema = document.components.schemas[nameOfKind(node)];
  if (schema === undefined) throw new Error(`There is no ${node.$ref}`);
  return resolve(document, schema);
}

/** How far a request can go. "Over 0" goes as far as 1 when there are only whole numbers, and else almost to 0. */
function reachOf(node: Schema, [word, sign, before = '']: (typeof LIMITS)[number]): number {
  const limitOf = (name: string) => {
    const limit = node[name];
    return typeof limit === 'number' ? limit * sign : Infinity;
  };
  const step = typesOf(node).includes('integer') ? 1 : 1e-6;
  return Math.min(limitOf(word), limitOf(before) - step);
}

/** Without its default, which belongs to the field and not to a kind. */
const kindsOf = (node: Schema): Schema[] =>
  node.anyOf ?? node.oneOf ?? [{ ...node, default: undefined }];
const nameOfKind = (node: Schema): string =>
  node.$ref?.split('/').at(-1) ?? typesOf(node).join(' or ');
const typesOf = (node: Schema): string[] => [node.type ?? 'anything'].flat();
const valuesOf = (node: Schema): unknown[] | undefined =>
  node.enum ?? ('const' in node ? [node.const] : undefined);
