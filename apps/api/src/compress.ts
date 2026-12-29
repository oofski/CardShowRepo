import { promisify } from 'node:util';
import { constants, gzip } from 'node:zlib';

import type { FastifyInstance } from 'fastify';

const packAt = promisify(gzip);
export const pack = (text: string): Promise<Buffer> =>
  packAt(text, { level: constants.Z_BEST_SPEED });
/** What is shorter fits into one packet anyway. */
const SMALLEST = 1_024;

/** One page of a search has 80 kB, and 16 kB like this. On the Wi-Fi of a show that is the difference. */
export function compressAnswers(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < SMALLEST) return payload;
    if (reply.hasHeader('content-encoding') || !takesGzip(req.headers['accept-encoding'])) {
      return payload;
    }
    const packed = await pack(payload);
    reply.header('content-encoding', 'gzip').removeHeader('content-length');
    return packed;
  });
}

/** "gzip;q=0" means: anything but gzip. */
export function takesGzip(accepted: string | string[] = ''): boolean {
  return String(accepted)
    .split(',')
    .some((coding) => /^\s*gzip\s*(?:;|$)(?!\s*q=0(?:\.0*)?\s*$)/i.test(coding));
}
