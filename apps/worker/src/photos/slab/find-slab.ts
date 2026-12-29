import {
  findSlab as findWith,
  type FoundSlab,
  type Raster,
  type Shape,
  SMALL_SIDE,
} from '@app/slab';
import sharp from 'sharp';

export async function findSlab(
  photo: Raster,
  shape: Shape = 'slab',
): Promise<FoundSlab | undefined> {
  const { data, width, height, channels } = photo;
  const k = SMALL_SIDE / Math.max(width, height);
  const small = await sharp(data, { raw: { width, height, channels } })
    .resize(Math.round(width * k), Math.round(height * k), { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: smallWidth, height: smallHeight } = small.info;
  const proxy = { data: small.data, width: smallWidth, height: smallHeight, channels: 3 } as const;
  return findWith(photo, proxy, shape);
}
