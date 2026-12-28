/**
 * One page that needs the same answer twice, the second time after the first has come. Next draws title and page side by
 * side, so there it depends on the moment. public.test.ts starts this with the React of a server.
 */
import { createRequire, registerHooks } from 'node:module';
import { text } from 'node:stream/consumers';

// Next writes this address without its ending, and only its own build understands that.
registerHooks({
  resolve: (name, context, next) =>
    next(name === 'next/headers' ? 'next/headers.js' : name, context),
});
const { lookUp } = await import('../src/server/public-api.ts');
const { createElement } = await import('react');
const { renderToReadableStream } = createRequire(import.meta.url)(
  'next/dist/compiled/react-server-dom-turbopack/server.node',
) as { renderToReadableStream: (page: unknown, files: object) => ReadableStream };

async function Page() {
  const title = await lookUp('GET /v1/shows', {});
  const page = await lookUp('GET /v1/shows', {});
  return `title ${title.state}, page ${page.state}`;
}
process.stdout.write(await text(renderToReadableStream(createElement(Page), {})));
