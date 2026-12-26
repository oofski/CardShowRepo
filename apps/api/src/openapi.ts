import type { FastifyInstance } from 'fastify';

interface Operation {
  requestBody?: {
    required: boolean;
    content: Record<string, { schema: { anyOf?: { type?: string }[] } }>;
  };
}

/**
 * The OpenAPI document as text that changes only when the API does. The type provider emits an input and
 * an output version of every named schema, used or not, so the unused ones are left out.
 */
export async function renderOpenApi(app: FastifyInstance): Promise<string> {
  await app.ready();
  const document = structuredClone(app.swagger()) as {
    paths?: Record<string, Record<string, Operation>>;
    components?: { schemas?: Record<string, unknown> };
  };

  // The generator calls every body required. One that can be null can also be left out.
  const operations = Object.values(document.paths ?? {}).flatMap((path) => Object.values(path));
  for (const { requestBody } of operations) {
    const json = requestBody?.content['application/json'];
    if (requestBody && json?.schema.anyOf?.some(({ type }) => type === 'null')) {
      requestBody.required = false;
    }
  }

  const schemas = document.components?.schemas ?? {};
  const used = new Set<string>();
  const collect = (node: unknown): void => {
    const references = JSON.stringify(node ?? null).matchAll(/"#\/components\/schemas\/([^"]+)"/g);
    for (const [, name] of references) {
      if (name === undefined || used.has(name)) continue;
      used.add(name);
      collect(schemas[name]);
    }
  };
  collect(document.paths);

  if (document.components !== undefined) {
    document.components.schemas = Object.fromEntries(
      [...used].sort().map((name) => [name, schemas[name]]),
    );
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}
