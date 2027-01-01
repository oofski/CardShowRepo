import { createDatabase, itemPhotos } from '@app/db';
import { type Cut, knownCorners, photoKeys } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { BadPhotoError } from './decode.ts';
import type { CutRequest, FoundCut } from './pictures.ts';
import { runTwice, TIMEOUT_MS } from './process.ts';
import { runLook } from './run.ts';

interface CutDependencies {
  pool: Pool;
  storage: PhotoStorage;
}

/** So many rows it reads at a time, most of which need nothing. No question to the database is a long one. */
const PAGE = 500;
/** Then it leaves the rest for the next run, which comes after 5 minutes. */
const LONGEST_MS = 4 * 60_000;

/**
 * Pictures that were made before D82 do not say where the card is on them. This looks at each of them once, writes it down,
 * and makes the small one again as the new ones are. The large one and the original stay as they are.
 *
 * It goes through the table once, one picture after the other, so that new photos never wait for more than one of these. It
 * can stop anywhere and run again: whatever is written down is done. After that a run does nothing, until the worker
 * starts anew.
 */
export function createCutFinder(deps: CutDependencies): (signal: AbortSignal) => Promise<void> {
  const db = createDatabase(deps.pool);
  let after: string | undefined;
  let failed: string | undefined;
  let isDone = false;
  return async (signal) => {
    const until = Date.now() + LONGEST_MS;
    const mayGoOn = () => !signal.aborted && Date.now() < until;
    while (!isDone && mayGoOn()) {
      const page = await db
        .select({ id: itemPhotos.id, isOpen: sql<boolean>`${isOpen}` })
        .from(itemPhotos)
        .where(after === undefined ? undefined : gt(itemPhotos.id, after))
        .orderBy(asc(itemPhotos.id))
        .limit(PAGE);
      for (const { id, isOpen } of page) {
        if (!mayGoOn()) return;
        try {
          if (isOpen) await findOne(deps, id, signal);
        } catch (error) {
          // It is the first of the next run. If it fails there too, the others do not wait for it any longer.
          if (failed !== id || signal.aborted) {
            failed = id;
            throw error;
          }
        }
        after = id;
      }
      isDone = page.length < PAGE;
    }
  };
}

/** A studio picture that people see, of which nobody has written down where the card is. */
const isOpen = and(
  eq(itemPhotos.status, 'ready'),
  gt(itemPhotos.rendering, 0),
  inArray(sql`${itemPhotos.checks} ->> 'cornerState'`, ['set', 'found']),
  sql`not (${itemPhotos.checks} ? 'cut')`,
);

async function findOne(
  { pool, storage }: CutDependencies,
  photoId: string,
  signal: AbortSignal,
): Promise<void> {
  const db = createDatabase(pool);
  const [photo] = await db
    .select()
    .from(itemPhotos)
    .where(and(eq(itemPhotos.id, photoId), isOpen));
  if (photo === undefined) return;
  const keys = photoKeys(photoId, photo.rendering);
  const isThis = and(eq(itemPhotos.id, photoId), eq(itemPhotos.rendering, photo.rendering));
  const save = (cut: Cut | null) =>
    db
      .update(itemPhotos)
      .set({ checks: sql`${itemPhotos.checks} || ${JSON.stringify({ cut })}::jsonb` })
      .where(isThis)
      .returning({ id: itemPhotos.id });

  const request = await openPicture(storage, keys, photo);
  const found = request && (await look(request, signal));
  if (!found) {
    await save(null);
    return;
  }
  // The same picture under the same name. Whoever has the one from before sees nothing wrong with it.
  await storage.upload(keys.thumbnail, new Uint8Array(found.thumbnail), 'image/webp');
  const saved = await save(found.cut);
  // Deleted or made again in the meantime, and then nobody else knows of this file.
  if (saved.length === 0) await storage.remove([keys.thumbnail]);
}

/** undefined when something is missing. Then nobody can know it. */
async function openPicture(
  storage: PhotoStorage,
  keys: ReturnType<typeof photoKeys>,
  photo: typeof itemPhotos.$inferSelect,
): Promise<CutRequest | undefined> {
  const load = async (key: string) => {
    const file = await storage.download(key);
    return file === 'too_large' ? undefined : file;
  };
  const file = await load(keys.large);
  if (file === undefined) return undefined;
  if (photo.checks?.measured) return { file, look: { card: null } }; // only a slab was measured
  const known = knownCorners(photo);
  const original = photo.originalType === null ? undefined : await load(keys.original);
  if (known === null || original === undefined) return undefined;
  return { file, look: { card: { original, corners: known.corners } } };
}

/**
 * A file that cannot be opened stays as it is. When only the process has ended, twice, the machine can be to blame: many of
 * these come at once, right after an update. So nothing is written down then, and it gets another try.
 */
async function look(request: CutRequest, signal: AbortSignal): Promise<FoundCut | null> {
  try {
    return await runTwice(() => runLook(request, { timeoutMs: TIMEOUT_MS, signal }), signal);
  } catch (error) {
    if (error instanceof BadPhotoError && error.problem !== 'failed') return null;
    throw error;
  }
}
