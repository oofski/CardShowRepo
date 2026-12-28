import { businessConfig } from '@app/config';
import {
  type Database,
  type JobSender,
  pushDevices,
  type Transaction,
  USER_LOCK,
  users,
} from '@app/db';
import { isPushAddress, type PushAddress } from '@app/providers';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { badField, HttpError } from './errors.ts';

/**
 * A phone belongs to whoever has signed in on it last, and gets the news of nobody else. The same phone again only
 * says that it is still there.
 */
export async function addDevice(
  tx: Transaction,
  jobs: JobSender,
  userId: string,
  address: PushAddress,
): Promise<{ deviceId: string; isNew: boolean }> {
  if (!isPushAddress(address.endpoint)) throw badField('/endpoint', 'unknown_service');
  // One after the other, so that the same phone at the same moment is greeted once, and the limit holds.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(USER_LOCK);
  const [known] = await tx
    .select({ userId: pushDevices.userId })
    .from(pushDevices)
    .where(eq(pushDevices.endpoint, address.endpoint))
    .for('update');
  const { p256dh, auth } = address;
  const [device] = await tx
    .insert(pushDevices)
    .values({ userId, ...address })
    .onConflictDoUpdate({
      target: pushDevices.endpoint,
      set: { userId, p256dh, auth, updatedAt: sql`now()` },
    })
    .returning({ id: pushDevices.id });
  if (device === undefined) throw new Error('The phone was not saved');
  const isNew = known?.userId !== userId;
  if (isNew) await jobs.send(tx, 'push.hello', { deviceId: device.id });
  const tooMany = tx
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId))
    .orderBy(desc(pushDevices.updatedAt), desc(pushDevices.createdAt))
    .offset(businessConfig.notifications.devicesPerPerson);
  await tx.delete(pushDevices).where(inArray(pushDevices.id, tooMany));
  return { deviceId: device.id, isNew };
}

export async function removeDevice(db: Database, userId: string, deviceId: string): Promise<void> {
  const removed = await db
    .delete(pushDevices)
    .where(and(eq(pushDevices.id, deviceId), eq(pushDevices.userId, userId)))
    .returning({ id: pushDevices.id });
  if (removed.length === 0) throw new HttpError(404, 'not_found', 'There is no such phone');
}
