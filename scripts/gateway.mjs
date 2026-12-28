// What Supabase puts in front of its servers and compose.yaml has not: a page from another address may use the photo
// storage, and the sign-in server gets the texts of its mails. Only for a developer's machine and the tests.
import { readFile } from 'node:fs/promises';
import http from 'node:http';

const STORAGE = new URL('http://storage:5000');
const forEveryPage = { 'access-control-allow-origin': '*' };

async function answer(request, response) {
  const path = request.url ?? '/';
  const template = /^\/templates\/(\w+\.html)$/.exec(path)?.[1];
  if (template !== undefined) {
    const text = await readFile(`/templates/${template}`).catch(() => undefined);
    response.writeHead(text === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(text);
    return;
  }
  if (request.method === 'OPTIONS') {
    response
      .writeHead(200, {
        ...forEveryPage,
        'access-control-allow-methods': 'GET,PUT,POST,DELETE,HEAD',
        'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*',
      })
      .end();
    return;
  }
  // With the address that the caller has used, because the backup signs it.
  const { method, headers } = request;
  const forwarded = http.request(new URL(path, STORAGE), { method, headers });
  forwarded.on('response', (found) => {
    response.writeHead(found.statusCode ?? 502, { ...found.headers, ...forEveryPage });
    found.pipe(response);
  });
  forwarded.on('error', () => {
    if (response.headersSent) response.destroy();
    else response.writeHead(502, forEveryPage).end();
  });
  response.on('close', () => forwarded.destroy());
  request.pipe(forwarded);
}

http
  .createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  })
  .listen(5001);
