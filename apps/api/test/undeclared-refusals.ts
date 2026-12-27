import type { FastifyInstance } from 'fastify';

import { renderOpenApi } from '../src/openapi.ts';

interface Line {
  msg?: string;
  code?: string;
  req?: { method: string; route: string };
  res?: { statusCode: number };
}

/**
 * Compares each refusal that a test has caused with the document of the API, because whoever writes the app has
 * nothing else. The status has to stand at the route, and the code there or in the list for all routes.
 */
export class UndeclaredRefusals {
  readonly #seen = new Set<string>();

  /** Takes a line of the log. */
  read(text: string): void {
    const { msg, code, req, res } = JSON.parse(text) as Line;
    if (msg !== 'request completed' || code === undefined) return;
    this.#seen.add(`${req?.method} ${req?.route} ${res?.statusCode} ${code}`);
  }

  async check(app: FastifyInstance): Promise<void> {
    const { info, paths } = JSON.parse(await renderOpenApi(app)) as {
      info: { description: string };
      paths: Record<string, Record<string, { description?: string; responses: object }>>;
    };
    const everywhere = new Set(
      [...info.description.matchAll(/^- \d{3} (\w+):/gm)].map(([, code]) => code),
    );
    const missing = [...this.#seen].filter((refusal) => {
      const [method = '', route = '', status = '', code = ''] = refusal.split(' ');
      const path = route.replaceAll(/:(\w+)/g, '{$1}');
      const operation = paths[path]?.[method === 'HEAD' ? 'get' : method.toLowerCase()];
      if (operation === undefined) return false; // unknown addresses, and what a test has added
      const isNamed =
        everywhere.has(code) || new RegExp(`\\b${code}\\b`).test(operation.description ?? '');
      return !(status in operation.responses && isNamed);
    });
    if (missing.length > 0) {
      throw new Error(`The document does not name these refusals:\n${missing.sort().join('\n')}`);
    }
  }
}
