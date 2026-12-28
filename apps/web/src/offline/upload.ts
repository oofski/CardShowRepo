/**
 * Why the file of a photo did not get to the storage. old_link: the next try needs a new one. cut_off: some of it was on
 * its way, so nothing is wrong with the storage or the photo. stopped: something else needed the connection.
 */
type Reason = 'refused' | 'old_link' | 'no_answer' | 'cut_off' | 'stopped';

export class NotUploaded extends Error {
  readonly reason: Reason;

  constructor(reason: Reason) {
    super('The photo did not arrive');
    this.reason = reason;
  }
}

/**
 * When nothing has moved for so long, the connection is dead. How long all of it takes does not matter: that is minutes in
 * a full hall. A phone can take over a whole photo at once and need as long as this to send it, so it must not be less.
 */
const STILL_MS = 120_000;

/** `onMove`: another part of it is on its way. */
export function upload(
  url: string,
  body: ArrayBuffer,
  contentType: string,
  { signal, onMove }: { signal: AbortSignal; onMove: () => void },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest(); // fetch() does not say how far it is
    const stop = () => request.abort();
    let hasMoved = false;
    let timer = setTimeout(stop, STILL_MS);
    request.upload.addEventListener('progress', ({ loaded }) => {
      hasMoved ||= loaded > 0;
      clearTimeout(timer);
      timer = setTimeout(stop, STILL_MS);
      onMove();
    });
    request.addEventListener('loadend', () => {
      clearTimeout(timer);
      const { status, responseText } = request;
      const isThere =
        (status >= 200 && status < 300) ||
        // An earlier one has arrived, and only its answer got lost.
        responseText.includes('KeyAlreadyExists');
      if (isThere) resolve();
      else if (status > 0) {
        reject(new NotUploaded(responseText.includes('InvalidJWT') ? 'old_link' : 'refused'));
      } else if (signal.aborted) reject(new NotUploaded('stopped'));
      else reject(new NotUploaded(hasMoved ? 'cut_off' : 'no_answer'));
    });
    signal.addEventListener('abort', stop, { once: true });
    request.open('PUT', url);
    request.setRequestHeader('content-type', contentType);
    request.send(body);
  });
}
