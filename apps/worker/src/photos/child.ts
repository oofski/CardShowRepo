// The process in which one photo is decoded. run.ts starts it and sends one request.
import { BadPhotoError } from './decode.ts';
import { makePictures, type PictureRequest } from './pictures.ts';
import type { Answer } from './run.ts';

// The worker is gone, so nobody is left to stop us. exit() would wait for the decoder.
const die = (): void => void process.kill(process.pid, 'SIGKILL');
process.once('disconnect', die);

process.once('message', (request: PictureRequest) => {
  const reply = (answer: Answer): void => {
    process.off('disconnect', die);
    process.send?.(answer, () => process.disconnect?.());
  };
  makePictures(request).then(
    (pictures) => reply({ pictures }),
    (error: unknown) => {
      if (error instanceof BadPhotoError) reply({ problem: error.problem });
      else reply({ failure: error instanceof Error ? error.message : 'unknown' });
    },
  );
});
