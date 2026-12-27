import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

interface StoredFile {
  body: Buffer;
  contentType: string;
  contentEncoding?: string | undefined;
  createdAt: Date;
}

export interface FakeStorage {
  url: string;
  /** What the server does with a request. silent = it never answers. */
  mode: 'ok' | 'down' | 'silent';
  /** By key. */
  files: Map<string, StoredFile>;
  /** The settings of the bucket, once it exists. */
  bucket: Record<string, unknown> | undefined;
  close: () => Promise<void>;
}

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req as AsyncIterable<Buffer>) parts.push(part);
  return Buffer.concat(parts);
}

/**
 * Answers like a Supabase Storage server with one bucket, over HTTP. `npm run photos:check` goes through
 * the same steps with the real server, so it shows that the two agree.
 */
export async function startFakeStorage(): Promise<FakeStorage> {
  const tokens = new Map<string, { key: string; expiresAt: number }>();
  const sign = (path: string, key: string, seconds: number) => {
    const token = randomUUID();
    tokens.set(token, { key, expiresAt: Date.now() + seconds * 1_000 });
    return `${path}/${key}?token=${token}`;
  };

  async function handle(req: IncomingMessage): Promise<[number, unknown] | StoredFile> {
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    const body = await bodyOf(req);
    const json = () => JSON.parse(body.toString()) as Record<string, unknown>;
    const fail = (code: string): [number, unknown] => [
      400,
      { statusCode: '400', code, message: code },
    ];
    const [, action = '', key = ''] =
      /^\/(bucket|object\/upload\/sign|object\/authenticated|object\/sign|object\/list|object)(?:\/[\w-]+)?(?:\/(.*))?$/.exec(
        pathname,
      ) ?? [];
    const what = `${req.method} ${action}`;

    // With a link nobody needs a key.
    if (what === 'PUT object/upload/sign' || what === 'GET object/sign') {
      const token = tokens.get(searchParams.get('token') ?? '');
      if (token === undefined || token.key !== key || token.expiresAt < Date.now())
        return fail('InvalidJWT');
    } else if (req.headers['apikey'] !== 'sb_secret_test') return fail('InvalidJWT');

    switch (what) {
      case 'POST bucket':
        if (storage.bucket !== undefined) return fail('BucketAlreadyExists');
        storage.bucket = json();
        return [200, { name: storage.bucket['name'] }];
      case 'PUT bucket':
        storage.bucket = { ...storage.bucket, ...json() };
        return [200, { message: 'Successfully updated' }];
      case 'GET bucket':
        return storage.bucket === undefined ? fail('NoSuchBucket') : [200, storage.bucket];
      case 'POST object/upload/sign':
        return [200, { url: sign('/object/upload/sign/photos', key, 7_200) }];
      case 'PUT object/upload/sign':
      case 'POST object': {
        if (storage.files.has(key) && req.headers['x-upsert'] !== 'true')
          return fail('KeyAlreadyExists');
        const types = storage.bucket?.['allowed_mime_types'] as string[] | undefined;
        const contentType = req.headers['content-type'] ?? '';
        if (types?.includes(contentType) === false) return fail('InvalidMimeType');
        if (body.length > Number(storage.bucket?.['file_size_limit']))
          return fail('EntityTooLarge');
        const contentEncoding = req.headers['content-encoding'];
        storage.files.set(key, { body, contentType, contentEncoding, createdAt: new Date() });
        return [200, { Key: `photos/${key}` }];
      }
      case 'GET object/sign':
      case 'GET object/authenticated':
        return storage.files.get(key) ?? fail('NoSuchKey');
      case 'DELETE object': {
        const removed = (json()['prefixes'] as string[]).filter((name) =>
          storage.files.delete(name),
        );
        return [200, removed.map((name) => ({ name }))];
      }
      case 'POST object/sign': {
        const { paths, expiresIn } = json() as { paths: string[]; expiresIn: number };
        const answer = paths.map((path) => ({
          path,
          signedURL: storage.files.has(path) ? sign('/object/sign/photos', path, expiresIn) : null,
        }));
        return [200, answer];
      }
      case 'POST object/list': {
        const { prefix, limit } = json() as { prefix: string; limit: number };
        const names = [...storage.files]
          .filter(([name]) => name.startsWith(`${prefix}/`))
          .toSorted(([, a], [, b]) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, limit)
          .map(([name, file]) => ({
            name: name.slice(prefix.length + 1),
            created_at: file.createdAt.toISOString(),
          }));
        return [200, names];
      }
      default:
        return [404, { code: 'NotFound', message: what }];
    }
  }

  const server = createServer((req, res) => {
    if (storage.mode === 'down') return void req.socket.destroy();
    if (storage.mode === 'silent') return;
    handle(req).then(
      (answer) => {
        if (Array.isArray(answer)) {
          res
            .writeHead(answer[0], { 'content-type': 'application/json' })
            .end(JSON.stringify(answer[1]));
          return;
        }
        const { body, contentType, contentEncoding } = answer;
        const encoding =
          contentEncoding === undefined ? {} : { 'content-encoding': contentEncoding };
        res.writeHead(200, { 'content-type': contentType, ...encoding }).end(body);
      },
      () => void req.socket.destroy(),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const storage: FakeStorage = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    mode: 'ok',
    files: new Map(),
    bucket: undefined,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  return storage;
}
