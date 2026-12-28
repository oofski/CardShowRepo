import type { Entry } from '../../offline/entries.ts';
import { presentEntries, readEntries } from '../../offline/store.ts';
import { choose } from '../../parts/ask.tsx';
import { lateText } from './entry-text.ts';

/**
 * Says what has become of something that waits, when it was too late to change or delete it. It went out a moment before,
 * or another tab has done something about it. `before`: nothing is said when it is still like that.
 */
export async function tellWhatHappened(id: string, before?: Entry['state']): Promise<void> {
  const all = await readEntries().catch(presentEntries);
  const entry = all.find((one) => one.id === id);
  if (entry !== undefined && entry.state === before && !entry.isUnclear) return;
  await choose({ ...lateText(entry), options: [{ value: 'ok', label: 'All right' }] });
}
