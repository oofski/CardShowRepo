// The process in which one photo is decoded. run.ts starts it and sends one request.
import { BadPhotoError } from './decode.ts';
import { drawWhite, lookForCut, makePictures } from './pictures.ts';
import type { Answer, Request } from './run.ts';

// The worker is gone, so nobody is left to stop us. exit() would wait for the decoder.
const die = (): void => void process.kill(process.pid, 'SIGKILL');
process.once('disconnect', die);

process.once('message', (request: Request) => {
  const send = (answer: Answer): void => void process.send?.(answer);
  const work =
    'white' in request
      ? drawWhite(request).then((white) => send({ white }))
      : 'look' in request
        ? lookForCut(request).then((found) => send({ found }))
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
