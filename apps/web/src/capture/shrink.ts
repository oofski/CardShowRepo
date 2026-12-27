/** Not built yet. A photo as an upright JPEG without the place where it was taken, the long side as many pixels at most. */
export async function shrink(file: Blob, _longSide: number): Promise<Shrunk> {
  return { file, width: 0, height: 0 };
}

export interface Shrunk {
  file: Blob;
  width: number;
  height: number;
}
