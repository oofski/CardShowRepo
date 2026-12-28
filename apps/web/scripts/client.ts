/**
 * Writes apps/web/src/api/schema.ts, the types of every route, from apps/api/openapi.json.
 *
 * --check   writes nothing. Fails when that file is out of date.
 *
 * It knows the parts of JSON Schema that our API uses, and stops at any other one. So nothing gets a wrong type quietly.
 */
import { readFile, writeFile } from 'node:fs/promises';

import { z } from 'zod';

const source = new URL('../../api/openapi.json', import.meta.url);
const target = new URL('../src/api/schema.ts', import.meta.url);

/** What says something about a value, and nothing about its type. */
const RULES = `minLength maxLength pattern format minimum maximum exclusiveMinimum
  minItems maxItems default readOnly propertyNames`.split(/\s+/);
const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
type TypeName = (typeof TYPES)[number];
interface Schema {
  $ref?: string | undefined;
  type?: TypeName | TypeName[] | undefined;
  enum?: (string | number | boolean)[] | undefined;
  const?: string | number | boolean | undefined;
  required?: string[] | undefined;
  properties?: Record<string, Schema> | undefined;
  additionalProperties?: boolean | Schema | undefined;
  /** false with prefixItems: nothing comes after them. */
  items?: false | Schema | undefined;
  prefixItems?: Schema[] | undefined;
  anyOf?: Schema[] | undefined;
  oneOf?: Schema[] | undefined;
  description?: string | undefined;
}
const constant = z.union([z.string(), z.number(), z.boolean()]);
const schema: z.ZodType<Schema> = z.lazy(() =>
  z.strictObject({
    $ref: z.string().optional(),
    type: z.union([z.enum(TYPES), z.array(z.enum(TYPES))]).optional(),
    enum: z.array(constant).optional(),
    const: constant.optional(),
    required: z.array(z.string()).optional(),
    properties: z.record(z.string(), schema).optional(),
    additionalProperties: z.union([z.boolean(), schema]).optional(),
    items: z.union([z.literal(false), schema]).optional(),
    prefixItems: z.array(schema).optional(),
    anyOf: z.array(schema).optional(),
    oneOf: z.array(schema).optional(),
    description: z.string().optional(),
    /** More rules for a text. A type in here would get lost. */
    allOf: z.array(z.strictObject({ pattern: z.string() })).optional(),
    ...Object.fromEntries(RULES.map((rule) => [rule, z.unknown().optional()])),
  }),
);

const content = z.record(z.string(), z.object({ schema })).optional();
const document = z.object({
  info: z.object({ version: z.string() }),
  paths: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        summary: z.string(),
        parameters: z
          .array(
            z.object({
              in: z.enum(['path', 'query']),
              name: z.string(),
              required: z.boolean().default(false),
              schema,
            }),
          )
          .default([]),
        requestBody: z.object({ required: z.boolean().default(false), content }).optional(),
        responses: z.record(z.string(), z.object({ content })),
      }),
    ),
  ),
  components: z.object({ schemas: z.record(z.string(), schema) }),
});
const quote = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const name = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key));

/** `spare`: what may be missing in a request. The app may write undefined there, because JSON leaves it out. */
function typeOf(node: Schema, spare: string): string {
  if (node.$ref !== undefined) return node.$ref.slice('#/components/schemas/'.length);
  if (node.const !== undefined)
    return typeof node.const === 'string' ? quote(node.const) : `${node.const}`;
  if (node.enum !== undefined)
    return node.enum.map((one) => (typeof one === 'string' ? quote(one) : `${one}`)).join(' | ');
  const { type: types } = node;
  const choices = node.anyOf ?? node.oneOf;
  if (choices !== undefined) return choices.map((one) => typeOf(one, spare)).join(' | ');
  if (Array.isArray(types))
    return types.map((type) => typeOf({ ...node, type }, spare)).join(' | ');
  switch (types) {
    case 'object': {
      if (node.properties !== undefined)
        return objectOf(node.properties, node.required ?? [], spare);
      const values = node.additionalProperties;
      return `Record<string, ${typeof values === 'object' ? typeOf(values, spare) : 'unknown'}>`;
    }
    case 'array':
      if (node.prefixItems !== undefined)
        return `[${node.prefixItems.map((one) => typeOf(one, spare)).join(', ')}]`;
      return !node.items ? 'unknown[]' : `(${typeOf(node.items, spare)})[]`;
    case 'integer':
      return 'number';
    case undefined:
      return 'unknown';
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return types;
  }
}

function objectOf(
  properties: Record<string, Schema>,
  required: readonly string[],
  spare: string,
): string {
  const fields = Object.entries(properties).map(([key, value]) => {
    const { description } = value;
    const comment =
      description === undefined ? '' : `/** ${description.replaceAll('*/', '* /')} */\n`;
    const isNeeded = required.includes(key);
    return `${comment}${name(key)}${isNeeded ? '' : '?'}: ${typeOf(value, spare)}${isNeeded ? '' : spare};`;
  });
  return `{\n${fields.join('\n')}\n}`;
}

/** Writes the types. Stops at a part of the document that it does not know. */
export function describeRoutes(openapi: unknown): string {
  const { info, paths, components } = document.parse(openapi);
  const routes = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, route]) => {
      const inputs = (['path', 'query'] as const).flatMap((where) => {
        const found = route.parameters.filter((one) => one.in === where);
        if (found.length === 0) return [];
        const properties = Object.fromEntries(found.map((one) => [one.name, one.schema]));
        const required = found.filter((one) => one.required).map((one) => one.name);
        return [
          `${where}${required.length > 0 ? '' : '?'}: ${objectOf(properties, required, ' | undefined')};`,
        ];
      });
      const body = Object.entries(route.requestBody?.content ?? {}).map(([type, one]) =>
        type === 'application/json' ? typeOf(one.schema, ' | undefined') : 'string',
      );
      if (body.length > 0)
        inputs.push(`body${route.requestBody?.required ? '' : '?'}: ${body.join(' | ')};`);
      const answers = Object.entries(route.responses)
        .filter(([status]) => status.startsWith('2'))
        .map(([, { content: one }]) =>
          one?.['application/json'] ? typeOf(one['application/json'].schema, '') : 'null',
        );
      return `/** ${route.summary} */\n${quote(`${method.toUpperCase()} ${path}`)}: {\ninput: {${inputs.join('\n')}};\nanswer: ${[...new Set(answers)].join(' | ')};\n};`;
    }),
  );
  const schemas = Object.entries(components.schemas).map(
    ([key, one]) => `export type ${key} = ${typeOf(one, '')};`,
  );

  return `// Made from apps/api/openapi.json by \`npm run client\`. Do not edit.\n
export const API_VERSION = ${quote(info.version)};\n
/** Every route, by its method and path. */
export interface Routes {\n${routes.join('\n')}\n}\n
${schemas.join('\n\n')}\n`;
}

if (import.meta.main) {
  const text = describeRoutes(JSON.parse(await readFile(source, 'utf8')));
  if (!process.argv.includes('--check')) await writeFile(target, text);
  else if ((await readFile(target, 'utf8')) !== text) {
    process.stderr.write('apps/web/src/api/schema.ts is out of date. Run: npm run client\n');
    process.exitCode = 1;
  }
}
