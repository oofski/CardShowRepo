import type { FastifyInstance } from 'fastify';

import { COLUMNS } from '../src/import-rows.ts';
import { renderOpenApi } from '../src/openapi.ts';

interface Schema {
  $ref?: string;
  format?: string;
  type?: string;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  properties?: Record<string, Schema>;
  items?: Schema;
}
interface Operation {
  parameters?: { in: string; name: string; schema: Schema }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

/**
 * Every place for an id that a request can have, such as "POST /v1/items body sellerId". Read from the schemas of the
 * routes, so nobody can forget a new one. The columns of a list are in no schema.
 */
export async function findIdFields(app: FastifyInstance): Promise<string[]> {
  const { paths, components } = JSON.parse(await renderOpenApi(app)) as Document;
  const idsIn = (schema: Schema, name: string): string[] => {
    const { $ref, properties = {}, items } = schema;
    if ($ref !== undefined) {
      return idsIn(components.schemas[$ref.split('/').at(-1) ?? ''] ?? {}, name);
    }
    const isId = schema.format === 'uuid' || (schema.type === 'string' && /ids?$/i.test(name));
    const parts = [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])];
    return [
      ...(isId ? [name] : []),
      ...parts.flatMap((part) => idsIn(part, name)),
      ...Object.entries(properties).flatMap(([key, part]) => idsIn(part, `${name}.${key}`)),
      ...(items === undefined ? [] : idsIn(items, `${name}[]`)),
    ];
  };
  const inDocument = Object.entries(paths).flatMap(([path, operations]) =>
    Object.entries(operations).flatMap(([method, { parameters = [], requestBody }]) => {
      const bodies = Object.values(requestBody?.content ?? {});
      return [
        ...parameters.flatMap((one) =>
          idsIn(one.schema, one.name).map((name) => `${one.in} ${name}`),
        ),
        ...bodies.flatMap(({ schema }) => idsIn(schema, '').map((name) => `body ${name.slice(1)}`)),
      ].map((place) => `${method.toUpperCase()} ${path} ${place}`);
    }),
  );
  const columns = Object.keys(COLUMNS).filter((column) => column.endsWith('Id'));
  return [
    ...new Set([...inDocument, ...columns.map((one) => `POST /v1/items/import column ${one}`)]),
  ].toSorted();
}
