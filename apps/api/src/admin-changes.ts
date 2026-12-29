import { type Database, changeRequests, type Transaction, users, writeAudit } from '@app/db';
import { CHANGE_PLACES, CHANGE_STATES, OPEN_CHANGES } from '@app/domain';
import { and, desc, eq, inArray, not, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { badField, badQuery, HttpError } from './errors.ts';
import { idSchema, publicSellerSchema } from './fields.ts';
import { idFor } from './ids.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';

type Reader = Pick<Database, 'select' | '$count'>;
type ChangeRow = typeof changeRequests.$inferSelect;

export const changeSchema = z
  .object({
    id: idSchema,
    text: z.string(),
    place: z.enum(CHANGE_PLACES).describe('Where it should be different'),
    state: z
      .enum(CHANGE_STATES)
      .describe('new: nobody has begun, and only now its text can change. later: not now'),
    version: z
      .string()
      .nullable()
      .describe('The version of the app that brought it. Only with live'),
    answer: z.string().nullable().describe('What whoever works on the app says about it'),
    createdAt: z.date(),
    madeBy: publicSellerSchema,
  })
  .meta({ id: 'ChangeRequest' });

const isOpen = inArray(changeRequests.state, [...OPEN_CHANGES]);

/** One page, those that are open first, and of both the newest first. */
export async function listChanges(db: Reader, { after, limit }: Page) {
  const rows = await readChanges(db)
    .where(after === undefined ? undefined : comesBehind(after))
    .orderBy(desc(isOpen), desc(changeRequests.createdAt), desc(changeRequests.id))
    .limit(limit + 1);
  const page = cutPage(rows, limit, ({ change, microseconds }) => ({
    id: change.id,
    microseconds,
  }));
  const last = page.rows.at(-1);
  return {
    changes: page.rows.map(viewChange),
    next: page.next && last ? `${isOpenRow(last.change) ? 'o' : 'c'}${page.next}` : null,
  };
}

const isOpenRow = ({ state }: Pick<ChangeRow, 'state'>) =>
  OPEN_CHANGES.some((open) => open === state);

/** The rows after the end of a page. Its first letter says in which half of the list that was: open or closed. */
function comesBehind(cursor: string): SQL | undefined {
  const { createdAt, id } = changeRequests;
  const older = comesAfter(createdAt, id, cursor.slice(1));
  if (cursor.startsWith('o')) return or(and(isOpen, older), not(isOpen));
  if (cursor.startsWith('c')) return and(not(isOpen), older);
  throw badQuery('/after', 'not_a_cursor');
}

const readChanges = (db: Reader) =>
  db
    .select({
      change: changeRequests,
      madeBy: { handle: users.handle, displayName: users.displayName },
      microseconds: microsecondsOf(changeRequests.createdAt),
    })
    .from(changeRequests)
    .innerJoin(users, eq(users.id, changeRequests.madeBy));

function viewChange({
  change,
  madeBy,
}: {
  change: ChangeRow;
  madeBy: z.input<typeof publicSellerSchema>;
}): z.input<typeof changeSchema> {
  const { madeBy: _id, updatedAt: _updatedAt, ...view } = change;
  return { ...view, madeBy };
}

export async function loadChange(db: Reader, changeId: string) {
  const [found] = await readChanges(db).where(eq(changeRequests.id, changeId));
  if (found === undefined) throw noSuchChange();
  return viewChange(found);
}

/** The same clientId again adds nothing, as for an item. */
export async function addChange(
  tx: Transaction,
  adminId: string,
  { clientId, text, place }: Pick<ChangeRow, 'text' | 'place'> & { clientId: string },
): Promise<{ changeId: string; isNew: boolean }> {
  const id = idFor(`${adminId}:change`, clientId);
  const added = await tx
    .insert(changeRequests)
    .values({ id, madeBy: adminId, text, place })
    .onConflictDoNothing({ target: changeRequests.id })
    .returning({ id: changeRequests.id });
  const isNew = added.length === 1;
  if (isNew) {
    await writeAudit(tx, {
      actorId: adminId,
      action: 'change.asked',
      entity: 'change',
      entityId: id,
      after: { place },
    });
  }
  return { changeId: id, isNew };
}

export type ChangeInput = {
  [K in 'text' | 'place' | 'state' | 'version' | 'answer']?: ChangeRow[K] | undefined;
};

/** Saves what is different. The same request a second time changes nothing. */
export async function updateChange(
  tx: Transaction,
  adminId: string,
  changeId: string,
  input: ChangeInput,
): Promise<void> {
  const before = await lockChange(tx, changeId);
  const wanted: ChangeRow = {
    ...before,
    text: input.text ?? before.text,
    place: input.place ?? before.place,
    state: input.state ?? before.state,
    answer: input.answer === undefined ? before.answer : input.answer,
  };
  wanted.version =
    wanted.state === 'live' ? (input.version ?? before.version) : (input.version ?? null);
  if (wanted.state === 'live' && wanted.version === null) throw badField('/version', 'required');
  if (wanted.state !== 'live' && wanted.version !== null)
    throw badField('/version', 'only_when_live');

  const names = ['text', 'place', 'state', 'version', 'answer'] as const;
  const changed = names.filter((name) => wanted[name] !== before[name]);
  if (changed.length === 0) return;
  const isRewritten = changed.includes('text') || changed.includes('place');
  if (isRewritten && before.state !== 'new') throw notNew();
  await tx
    .update(changeRequests)
    .set(Object.fromEntries(changed.map((name) => [name, wanted[name]])))
    .where(eq(changeRequests.id, changeId));
  await writeAudit(tx, {
    actorId: adminId,
    action: 'change.updated',
    entity: 'change',
    entityId: changeId,
    before: forHistory(before, changed),
    after: forHistory(wanted, changed),
  });
}

/** The history stays for ever, so it only says that somebody wrote something else, and not what. */
function forHistory(row: ChangeRow, changed: readonly (keyof ChangeInput)[]) {
  const hidden = { text: 'not kept here', answer: row.answer === null ? null : 'not kept here' };
  return Object.fromEntries(changed.map((name) => [name, { ...row, ...hidden }[name]]));
}

export async function deleteChange(
  tx: Transaction,
  adminId: string,
  changeId: string,
): Promise<void> {
  const { state, place } = await lockChange(tx, changeId);
  if (state !== 'new') throw notNew();
  await tx.delete(changeRequests).where(eq(changeRequests.id, changeId));
  await writeAudit(tx, {
    actorId: adminId,
    action: 'change.deleted',
    entity: 'change',
    entityId: changeId,
    before: { place },
  });
}

async function lockChange(tx: Transaction, changeId: string): Promise<ChangeRow> {
  const [found] = await tx
    .select()
    .from(changeRequests)
    .where(eq(changeRequests.id, changeId))
    .for('update');
  if (found === undefined) throw noSuchChange();
  return found;
}

const noSuchChange = () => new HttpError(404, 'not_found', 'There is no such change');
const notNew = () =>
  new HttpError(409, 'change_not_new', 'Somebody has begun with this change already');
