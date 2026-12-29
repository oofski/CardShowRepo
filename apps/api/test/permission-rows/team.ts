import { users } from '@app/db';
import { eq } from 'drizzle-orm';

import { accounts, admins, type Route, type Scene } from '../permission-table.ts';

const addTeammate = async ({ api }: Scene) => ({
  handle: (await api.addPerson({}, { isAdmin: true })).handle,
});
const addFormer = async (scene: Scene) => {
  const teammate = await addTeammate(scene);
  await scene.api.db.update(users).set({ isAdmin: false }).where(eq(users.handle, teammate.handle));
  return teammate;
};

export const rows: Record<string, Route> = {
  // Without the right address the answer is a no for everybody. Who gets a yes is in team.test.ts.
  'POST /v1/me/team': { expected: accounts(200) },
  'GET /v1/admin/team': { expected: admins(200) },
  'POST /v1/admin/team/{handle}': { params: addFormer, expected: admins(200) },
  'DELETE /v1/admin/team/{handle}': { params: addTeammate, expected: admins(200) },
};
