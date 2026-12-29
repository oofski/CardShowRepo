import type { Corners } from '@app/domain';

import { signedInId } from '../auth/session.ts';
import type { AddBody, AddEntry, ItemRef, PhotoEntry } from '../offline/entries.ts';
import { keep } from '../offline/waiting.ts';
import { toSend } from './corners.ts';

// How something new gets into the queue. The API is never asked from here.

const common = (sellerId: string, title: string) => ({
  id: crypto.randomUUID(),
  userId: signedInId() ?? '',
  sellerId,
  madeAt: new Date().toISOString(),
  title,
  state: 'waiting' as const,
  isUnclear: false,
  tries: 0,
});

export interface NewItem {
  sellerId: string;
  isForCollection?: true | undefined;
  /** What the lists show until the API has answered. */
  title: string;
  body: AddBody;
  /** The barcode of a box that nobody has named yet. The page Waiting asks which one it is. */
  upc?: string;
}

/** Rejects when the phone cannot keep it. */
export async function keepItem({
  sellerId,
  isForCollection,
  title,
  body,
  upc,
}: NewItem): Promise<AddEntry> {
  const entry: AddEntry = {
    ...common(sellerId, title),
    kind: 'add',
    body,
    ...(upc !== undefined && { upc, state: 'draft' }),
    ...(isForCollection && { isForCollection }),
  };
  await keep(entry);
  return entry;
}

/** Whose photos these are. */
export interface PhotoOf {
  item: ItemRef;
  sellerId: string;
  title: string;
}

/** `corners`: only when a person has seen them. Gives the id of the entry. */
export async function keepPhoto(
  { item, sellerId, title }: PhotoOf,
  side: PhotoEntry['side'],
  file: Blob,
  corners?: Corners,
): Promise<string> {
  const entry: PhotoEntry = {
    ...common(sellerId, title),
    kind: 'photo',
    item,
    side,
    contentType: 'image/jpeg',
    bytes: file.size,
    ...(corners && { corners: toSend(corners) }),
  };
  await keep(entry, await file.arrayBuffer());
  return entry.id;
}
