// The process in which one photo is decoded. run.ts starts it and sends one request.
import { BadPhotoError } from './decode.ts';
import { drawWhite, makePictures, type PictureRequest, type WhiteRequest } from './pictures.ts';
import type { Answer } from './run.ts';

// The worker is gone, so nobody is left to stop us. exit() would wait for the decoder.
const die = (): void => void process.kill(process.pid, 'SIGKILL');
process.once('disconnect', die);

process.once('message', (request: PictureRequest | WhiteRequest) => {
  const send = (answer: Answer): void => void process.send?.(answer);
  const work =
    'white' in request
      ? drawWhite(request).then((white) => send({ white }))
      : makePictures(request, send);
  work.then(
    () => finish(),
    (error: unknown) => {
      if (error instanceof BadPhotoError) finish({ problem: error.problem });
      else finish({ failure: error instanceof Error ? error.message : 'unknown' });
    },
  );
});

function finish(answer: Answer = 'done'): void {
  process.off('disconnect', die);
  process.send?.(answer, () => process.disconnect?.());
}
