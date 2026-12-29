'use client';
import { refusalText } from '../../api/refusals.ts';
import type { Send } from '../../api/use-send.ts';
import { dropItem, type Item } from '../../offline/copy.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { toast } from '../../parts/toast.tsx';
import { replace } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { Line, Menu } from '../browse/Menu.tsx';

interface ItemMenuProps {
  item: Item;
  /** The page shows that it goes on. */
  remove: Send<'DELETE /v1/items/{itemId}'>;
  onTakeDown: () => Promise<void>;
  onGone: () => void;
  /** The list that it is in. Its own page is below that. */
  list: string;
}

/** What somebody seldom does with an own card. */
export function ItemMenu({ item, remove, onTakeDown, onGone, list }: ItemMenuProps) {
  const { id: itemId, visibility } = item;
  const name = cardName(item).line1;
  async function drop(): Promise<void> {
    const isSure = await ask({
      title: `Delete ${name}?`,
      text:
        list === '/inventory'
          ? 'Its photos and what you have written about it go, too. When it is sold, tap on “Sold” instead.'
          : 'Its photos go, too.',
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    if (!isSure) return;
    const { error } = await remove.send({ path: { itemId } });
    // The answer to an earlier try got lost.
    if (error !== undefined && error.code !== 'not_found') {
      await choose({
        title: 'It was not deleted',
        text: `${name}: ${refusalText(remove.route, error).text}`,
        options: [{ value: 'ok', label: 'All right' }],
      });
      return;
    }
    onGone();
    await dropItem(itemId);
    toast(`${name} is deleted.`);
    if (location.pathname === `${list}/${itemId}`) replace(list);
  }
  return (
    <Menu>
      {visibility !== 'private' && (
        <>
          <Line icon="person" href={`/items/${itemId}`}>
            See it as a buyer
          </Line>
          <Line icon="lock" needsConnection onTap={onTakeDown}>
            Take it down
          </Line>
        </>
      )}
      <Line icon="trash" needsConnection onTap={drop}>
        Delete
      </Line>
    </Menu>
  );
}
