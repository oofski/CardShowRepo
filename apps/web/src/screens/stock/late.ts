import type { Entry } from '../../offline/entries.ts';
import { presentEntries, readEntries } from '../../offline/store.ts';
import { choose } from '../../parts/ask.tsx';
import { entryText } from './entry-text.ts';

/**
 * Says what has become of something that waits, when it was too late to change or delete it. It went out a moment before,
 * or another tab has done something about it. `before`: nothing is said when it is still like that.
 */
export async function tellWhatHappened(id: string, before?: Entry['state']): Promise<void> {
  const all = await readEntries().catch(presentEntries);
  const entry = all.find((one) => one.id === id);
  if (entry !== undefined && entry.state === before && !entry.isUnclear) return;
  const [title, text] =
    entry === undefined
      ? ['It is not here any more', 'It was changed or deleted in another window of the app.']
      : entry.state === 'done'
        ? ['It is sent already', `It cannot be changed any more. ${entryText(entry)}`]
        : entry.isUnclear
          ? [
              'It is on its way already',
              'It cannot be changed any more. We know in a moment whether it has arrived.',
            ]
          : ['Look at it again', 'Something has happened to it in another window of the app.'];
  await choose({ title, text, options: [{ value: 'ok', label: 'All right' }] });
}
