import { businessConfig } from '@app/config';
import type { itemPhotos } from '@app/db';
import { CUT_SHAPES, photoKeys } from '@app/domain';
import { type PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { z } from 'zod';

const { viewLinkMinutes } = businessConfig.photos;
/** For the descriptions of the fields that have one. */
export const LINK_TIME = `The link works for at least ${viewLinkMinutes / 2} minutes`;

const part = z.number();
/** Whoever sees a picture sees this too, so it says nothing new. */
export const cutSchema = z
  .object({
    shape: z.enum(CUT_SHAPES).describe('card: without a case, or in a sleeve or a toploader'),
    left: part,
    top: part,
    width: part.describe('As left, top and height a share of the whole picture, from 0 to 1'),
    height: part,
    aspect: part.describe('Width divided by height of the card, as people see it'),
    radius: part.describe('Of its round corners, as a share of its width'),
  })
  .nullable()
  .describe(
    'Where the slab or the card is in the picture, the same for each size of it. Show only this part, without the ground ' +
      'around it. null = it is not known for sure, or a whole photo: show all of it',
  )
  .meta({ id: 'Cut' });

/** For half of its time a link is given out again. Whoever gets it last still has the other half. */
const AGAIN_MS = (viewLinkMinutes * 60_000) / 2;
/** About 10 MB. */
const MOST_LINKS = 20_000;
const PAUSE_MS = 5_000;

export interface PhotoLinks {
  large: string;
  thumbnail: string;
  original: string | null;
}

/** Links by the id of the photo. A photo without them has nothing to show, or the storage does not answer. */
export async function makeLinks(
  storage: PhotoStorage,
  photos: readonly Pick<typeof itemPhotos.$inferSelect, 'id' | 'rendering' | 'originalType'>[],
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<Map<string, PhotoLinks>> {
  const shown = photos
    .filter((photo) => photo.rendering > 0)
    .map((photo) => ({ photo, keys: photoKeys(photo.id, photo.rendering) }));
  const links = await linksFor(
    storage,
    shown.flatMap(({ photo, keys }) => [
      keys.large,
      keys.thumbnail,
      ...(photo.originalType === null ? [] : [keys.original]),
    ]),
    onUnavailable,
  );
  const result = new Map<string, PhotoLinks>();
  for (const { photo, keys } of shown) {
    const [large, thumbnail] = [links.get(keys.large), links.get(keys.thumbnail)];
    if (large === undefined || thumbnail === undefined) continue;
    result.set(photo.id, { large, thumbnail, original: links.get(keys.original) ?? null });
  }
  return result;
}

interface Memory {
  links: Map<string, { link: string; until: number }>;
  /** Since a failure nobody asks before this time. 0 = there was none. */
  pausedUntil: number;
}
const memories = new WeakMap<PhotoStorage, Memory>();

/**
 * Phones and the network of Supabase keep a picture under its whole link. With a new link in each answer everybody at
 * a show would load each picture again and again.
 *
 * It asks nobody whether they may see a file. The caller has just read in the tables that they may, and which picture
 * is the present one, so a link that is remembered never outlives that. The names of the files are never used twice.
 */
async function linksFor(
  storage: PhotoStorage,
  keys: readonly string[],
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<Map<string, string>> {
  const memory: Memory = memories.get(storage) ?? { links: new Map(), pausedUntil: 0 };
  memories.set(storage, memory);
  const now = Date.now();
  const found = new Map<string, string>();
  const missing: string[] = [];
  for (const key of keys) {
    const known = memory.links.get(key);
    if (known !== undefined && known.until > now) found.set(key, known.link);
    else missing.push(key);
  }
  if (missing.length === 0 || memory.pausedUntil > now) return found;

  // After a failure one request finds out whether the storage is back. The others do not wait for that.
  const isAgain = memory.pausedUntil !== 0;
  if (isAgain) memory.pausedUntil = now + PAUSE_MS;
  try {
    for (const [key, link] of await storage.createViewLinks(missing, viewLinkMinutes * 60)) {
      found.set(key, link);
      memory.links.delete(key); // so that it goes to the end
      memory.links.set(key, { link, until: now + AGAIN_MS });
    }
    memory.pausedUntil = 0;
  } catch (error) {
    if (!(error instanceof ProviderUnavailableError)) throw error;
    const isKnown = isAgain || memory.pausedUntil !== 0; // an outage is one problem
    memory.pausedUntil = Date.now() + PAUSE_MS;
    if (!isKnown) onUnavailable(error);
  }
  for (const key of memory.links.keys()) {
    if (memory.links.size <= MOST_LINKS) break;
    memory.links.delete(key);
  }
  return found;
}
