import { ApiError, type Call, type Input } from '../../api/call.ts';
import { repeat } from '../../api/repeat.ts';
import { shrink } from '../../capture/shrink.ts';

type Body = Input<'POST /v1/sales/{saleId}/evidence'>['body'];
const LONG_SIDE = 1_600;
const PATIENCE_MS = 120_000;

/** Sends a photo of a problem. It is only there once the storage has it and the API knows that. */
export async function sendEvidence(call: Call, saleId: string, file: File): Promise<void> {
  const { file: photo } = await shrink(file, LONG_SIDE);
  const contentType = photo.type as Body['contentType']; // for another one the API says so
  const { photo: evidence, upload } = await call('POST /v1/sales/{saleId}/evidence', {
    path: { saleId },
    body: { contentType, bytes: photo.size },
  });
  const path = { saleId, evidenceId: evidence.id };
  const route = 'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded';
  await repeat(async () => {
    const answer = await fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: photo,
      signal: AbortSignal.timeout(PATIENCE_MS),
    }).catch(() => undefined);
    // The storage refuses the same file a second time. Then the first one has arrived, and only its answer got lost.
    const isThere = answer?.ok || (await answer?.text())?.includes('KeyAlreadyExists');
    if (!isThere) throw new ApiError(route, answer?.status === 429 ? 429 : 0);
  });
  await repeat(() => call(route, { path }));
}
