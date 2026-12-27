import { z } from 'zod';

import { ProviderUnavailableError } from './errors.ts';

export interface PhotoStorage {
  /** Makes the bucket, or gives it our rules again. A step of the set-up, like the migrations. */
  prepare(): Promise<void>;
  /** Settings that would show private photos or keep deleted ones. */
  findProblems(): Promise<string[]>;
  /**
   * A link for one upload to a new name. It is valid for two hours, cannot be taken back, and works
   * again after the file is deleted.
   */
  createUploadLink(key: string): Promise<string>;
  /** undefined = there is no such file. 'too_large' does not get better with another try. */
  download(key: string): Promise<Buffer | 'too_large' | undefined>;
  /** Replaces what is there, so that a job can run twice. */
  upload(key: string, file: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  /** Files that do not exist are fine. */
  remove(keys: readonly string[]): Promise<void>;
  /** Links by key. A file that does not exist is left out. */
  createViewLinks(keys: readonly string[], seconds: number): Promise<Map<string, string>>;
  /** The files directly in a folder, the oldest first. */
  list(folder: string, limit: number): Promise<{ key: string; createdAt: Date }[]>;
}

export interface SupabaseStorageOptions {
  /** https://<project>.supabase.co/storage/v1, no slash at the end. */
  url: string;
  /** sb_secret_... It opens every file. On a developer's machine a token of the local server. */
  secretKey: string;
  /** The largest upload. */
  maxBytes: number;
}

/** Private: what is in it can only be seen through links that we make. */
const bucket = 'photos';
export const PHOTO_TYPES = ['image/jpeg', 'image/webp', 'image/png'] as const;

/** The most paths that the server signs in one request, and what it advises for deleting. */
const PER_REQUEST = 1_000;

/** Someone waits for a page meanwhile, and it works without pictures too. */
const VIEW_LINKS_MS = 2_000;

/** Nearly every failure is a status 400. Only the code tells them apart. */
const failureSchema = z.object({ code: z.string() });
const uploadLinkSchema = z.object({ url: z.string().startsWith('/object/upload/sign/') });
const bucketSchema = z.object({
  public: z.boolean(),
  versioning_status: z.string().optional(),
  file_size_limit: z.number().nullable(),
  allowed_mime_types: z.array(z.string()).nullable(),
});
const viewLinksSchema = z.array(
  z.object({ path: z.string(), signedURL: z.string().startsWith('/object/sign/').nullable() }),
);
// A folder has no date, so this refuses one instead of taking it for a very old file.
const listSchema = z.array(z.object({ name: z.string(), created_at: z.iso.datetime() }));

export function createSupabaseStorage(options: SupabaseStorageOptions): PhotoStorage {
  const { url, secretKey, maxBytes } = options;
  const headers: Record<string, string> = { apikey: secretKey };
  // The keys of a real project are not tokens, and must not be sent as one.
  if (!secretKey.startsWith('sb_')) headers['authorization'] = `Bearer ${secretKey}`;

  /** Returns the answer, or the code of a failure that the caller expects. */
  async function send(
    method: string,
    path: string,
    body?: { json: unknown } | { file: Uint8Array<ArrayBuffer>; headers: Record<string, string> },
    expected?: string,
    signal?: AbortSignal,
  ): Promise<Response | string> {
    const isFile = body !== undefined && 'file' in body;
    try {
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          ...headers,
          ...(isFile ? body.headers : body && { 'content-type': 'application/json' }),
        },
        body: isFile ? body.file : body ? JSON.stringify(body.json) : null,
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(isFile || method === 'GET' ? 30_000 : 10_000),
      });
      if (response.ok) return response;
      const { code } = failureSchema.parse(await response.json());
      if (code === expected) return code;
      throw new Error(`HTTP ${response.status} ${code}`);
    } catch (error) {
      throw unavailable(error);
    }
  }

  async function ask<T>(
    schema: z.ZodType<T>,
    method: string,
    path: string,
    json?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const body = json === undefined ? undefined : { json };
    return read(schema, await send(method, path, body, undefined, signal));
  }

  async function read<T>(schema: z.ZodType<T>, response: Response | string): Promise<T> {
    try {
      return schema.parse(typeof response === 'string' ? undefined : await response.json());
    } catch (error) {
      throw unavailable(error);
    }
  }

  const rules = { public: false, file_size_limit: maxBytes, allowed_mime_types: PHOTO_TYPES };

  return {
    async prepare() {
      const json = { id: bucket, name: bucket, ...rules };
      const made = await send('POST', '/bucket', { json }, 'BucketAlreadyExists');
      if (typeof made === 'string') await send('PUT', `/bucket/${bucket}`, { json: rules });
    },

    async findProblems() {
      const answer = await send('GET', `/bucket/${bucket}`, undefined, 'NoSuchBucket');
      if (typeof answer === 'string') {
        return ['the bucket for photos is missing, run npm run storage:prepare'];
      }
      const found = await read(bucketSchema, answer);
      const problems: string[] = [];
      if (found.public) problems.push('the bucket is public, so anyone can open every photo');
      if ((found.versioning_status ?? 'DISABLED') !== 'DISABLED') {
        problems.push('the bucket keeps old versions, so deleted photos stay');
      }
      if (found.file_size_limit !== maxBytes) problems.push('the bucket has another size limit');
      if (found.allowed_mime_types?.toSorted().join() !== PHOTO_TYPES.toSorted().join()) {
        problems.push('the bucket allows other types of files');
      }
      return problems;
    },

    async createUploadLink(key) {
      const path = `/object/upload/sign/${bucket}/${key}`;
      return url + (await ask(uploadLinkSchema, 'POST', path)).url;
    },

    async download(key) {
      const path = `/object/authenticated/${bucket}/${key}`;
      const response = await send('GET', path, undefined, 'NoSuchKey');
      if (typeof response === 'string') return undefined;
      try {
        // Counted here too, because the uploader can say that the file is compressed. fetch() unpacks it,
        // and one kilobyte can become 500 megabytes.
        const parts: Uint8Array[] = [];
        let size = 0;
        const body: AsyncIterable<Uint8Array> | null = response.body;
        for await (const part of body ?? []) {
          size += part.length;
          if (size > maxBytes) return 'too_large'; // leaving the loop ends the download
          parts.push(part);
        }
        return Buffer.concat(parts);
      } catch (error) {
        throw unavailable(error);
      }
    },

    async upload(key, file, contentType) {
      await send('POST', `/object/${bucket}/${key}`, {
        file,
        headers: {
          'content-type': contentType,
          'cache-control': 'max-age=31536000', // a new picture gets a new name
          'x-upsert': 'true',
        },
      });
    },

    async remove(keys) {
      for (const prefixes of inParts(keys)) {
        await send('DELETE', `/object/${bucket}`, { json: { prefixes } });
      }
    },

    async createViewLinks(keys, seconds) {
      const signal = AbortSignal.timeout(VIEW_LINKS_MS); // one for all parts
      const answers = await Promise.all(
        inParts(keys).map((paths) => {
          const json = { expiresIn: seconds, paths };
          return ask(viewLinksSchema, 'POST', `/object/sign/${bucket}`, json, signal);
        }),
      );
      const links = new Map<string, string>();
      for (const { path, signedURL } of answers.flat()) {
        if (signedURL !== null) links.set(path, url + signedURL);
      }
      return links;
    },

    async list(folder, limit) {
      const files = await ask(listSchema, 'POST', `/object/list/${bucket}`, {
        prefix: folder,
        limit,
        offset: 0,
        sortBy: { column: 'created_at', order: 'asc' },
      });
      return files.map(({ name, created_at: createdAt }) => ({
        key: `${folder}/${name}`,
        createdAt: new Date(createdAt),
      }));
    },
  };
}

function inParts(keys: readonly string[]): string[][] {
  return Array.from({ length: Math.ceil(keys.length / PER_REQUEST) }, (_, index) =>
    keys.slice(index * PER_REQUEST, (index + 1) * PER_REQUEST),
  );
}

function unavailable(cause: unknown): ProviderUnavailableError {
  return cause instanceof ProviderUnavailableError
    ? cause
    : new ProviderUnavailableError('Supabase Storage', cause);
}
