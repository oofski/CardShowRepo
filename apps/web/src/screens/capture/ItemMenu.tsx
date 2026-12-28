'use client';
import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { refusalText } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { dropItem, type Item } from '../../offline/copy.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { toast } from '../../parts/toast.tsx';
import { replace } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { Line, Menu } from '../browse/Menu.tsx';

interface ItemMenuProps {
  item: Item;
  onTakeDown: () => Promise<boolean>;
}

/** What somebody seldom does with an own card. */
export function ItemMenu({ item, onTakeDown }: ItemMenuProps) {
  const { id: itemId, visibility } = item;
  const remove = useSend('DELETE /v1/items/{itemId}', { refresh: ABOUT_ITEMS });
  async function drop(): Promise<void> {
    const isSure = await ask({
      title: `Delete ${cardName(item).line1}?`,
      text: 'Its photos and what you have written about it go, too. When it is sold, tap on “Sold” instead.',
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
        text: refusalText(remove.route, error).text,
        options: [{ value: 'ok', label: 'All right' }],
      });
      return;
    }
    await dropItem(itemId);
    toast('Deleted.');
    if (location.pathname === `/inventory/${itemId}`) replace('/inventory');
  }
  async function takeDown(): Promise<void> {
    if (await onTakeDown()) toast('Only your shop sees it now.');
  }
  return (
    <Menu>
      {visibility !== 'private' && (
        <>
          <Line icon="person" href={`/items/${itemId}`}>
            See it as a buyer
          </Line>
          <Line icon="lock" onTap={takeDown}>
            Take it down
          </Line>
        </>
      )}
      <Line icon="trash" onTap={drop}>
        Delete
      </Line>
    </Menu>
  );
}
