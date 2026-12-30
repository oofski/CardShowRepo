import type { Exposure } from './exposure.ts';
import { LONG_SIDE, MOST_BYTES, QUALITIES } from './settings.ts';

export interface Shrunk {
  file: Blob;
  width: number;
  height: number;
  /** From the file before it was made smaller. It stays on the phone, and only says how dark it was. */
  exposure?: Exposure;
}

/** This phone cannot read the file as a picture. otherText('photo', problem) has the words for it. */
export class NoPhoto extends Error {
  readonly problem: 'heic' | 'unsupported_type' | 'damaged';

  constructor(problem: NoPhoto['problem']) {
    super('This file is no photo');
    this.name = 'NoPhoto';
    this.problem = problem;
  }
}

/**
 * A photo as an upright JPEG, the long side as many pixels at most, and small enough to go out in a full hall. Nothing
 * but the picture is left of the file: not where it was taken, and not with which phone. Throws a NoPhoto.
 */
export async function shrink(file: Blob, longSide: number): Promise<Shrunk> {
  const address = URL.createObjectURL(file);
  const image = new Image();
  image.src = address;
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image; // upright already
    return await toJpeg(image, { x: 0, y: 0, width, height }, longSide);
  } catch {
    throw new NoPhoto(await kindOf(file));
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** By its first bytes, because a name can say anything. */
async function kindOf(file: Blob): Promise<NoPhoto['problem']> {
  const bytes = new Uint8Array(
    await file
      .slice(0, 12)
      .arrayBuffer()
      .catch(() => new ArrayBuffer()),
  );
  const text = String.fromCodePoint(...bytes);
  if (text.slice(4, 8) === 'ftyp') return 'heic';
  const isKnown = /^(?:\u00ff\u00d8\u00ff|\u0089PNG|RIFF.{4}WEBP)/s.test(text);
  return isKnown ? 'damaged' : 'unsupported_type';
}

/** A part of a picture, in its own pixels. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the camera shows at this moment, or a file that is open. */
export async function toJpeg(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  { x, y, width, height }: Area,
  longSide: number = LONG_SIDE,
): Promise<Shrunk> {
  const scale = Math.min(1, longSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const size = { width: canvas.width, height: canvas.height };
  try {
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('No room for the picture');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, x, y, width, height, 0, 0, size.width, size.height);
    for (const quality of QUALITIES) {
      const file = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', quality);
      });
      if (file === null) throw new Error('No picture');
      if (file.size <= MOST_BYTES) return { file, ...size };
    }
  } finally {
    canvas.width = 0; // an iPhone gives the memory back late otherwise
  }
  return toJpeg(source, { x, y, width, height }, Math.max(size.width, size.height) * 0.75);
}

/** By a quarter to the right, for a photo that has no corners to turn. */
export async function turnPhoto({ file, width, height }: Shrunk): Promise<Shrunk> {
  const picture = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [height, width];
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('No room for the picture');
  context.translate(height, 0);
  context.rotate(Math.PI / 2);
  context.drawImage(picture, 0, 0);
  picture.close();
  return toJpeg(canvas, { x: 0, y: 0, width: height, height: width });
}
