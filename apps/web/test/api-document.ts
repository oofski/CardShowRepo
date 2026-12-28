import { readFileSync } from 'node:fs';

interface Operation {
  description?: string;
  requestBody?: unknown;
}
const document = JSON.parse(
  readFileSync(new URL('../../api/openapi.json', import.meta.url), 'utf8'),
) as {
  info: { description: string };
  paths: Record<string, Record<string, Operation>>;
};

/** What the API says about itself, for tests that go through all of it. */
export const API = {
  description: document.info.description,
  routes: Object.fromEntries(
    Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, { description = '', requestBody }]) => [
        `${method.toUpperCase()} ${path}`,
        { description, body: JSON.stringify(requestBody ?? null) },
      ]),
    ),
  ),
};
