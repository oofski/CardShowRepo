import { createLogger } from '@app/observability';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';

import { checkLock, photoCommand } from '../src/photos/lock.ts';
import { runPictures } from '../src/photos/run.ts';

// The other half needs our image, where the lock holds: `npm run image:check` tries it there.
it('photos still work where the process cannot be locked in, and somebody hears of it once', async () => {
  const reportError = vi.fn<(error: unknown) => void>();
  const logger = createLogger({ service: 'worker', level: 'silent', rawErrorMessages: true });
  await checkLock({ logger, reportError });
  expect(reportError).toHaveBeenCalledOnce();
  expect(reportError.mock.calls[0]?.[0]).toMatchObject({
    name: 'PhotoProcessNotLocked',
    code: 'start_failed',
  });

  expect(photoCommand('script.ts')).toEqual([process.execPath, ['script.ts']]);
  const create = { width: 300, height: 400, channels: 3, background: '#804020' } as const;
  const file = await sharp({ create }).jpeg().toBuffer();
  const { signal } = new AbortController();
  const { pictures } = await runPictures({ file, slab: null }, { timeoutMs: 10_000, signal });
  expect(pictures.large.length).toBeGreaterThan(0);
});
