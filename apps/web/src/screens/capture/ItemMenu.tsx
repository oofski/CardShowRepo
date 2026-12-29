'use client';
import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { refusalText } from '../../api/refusals.ts';
import { type Send, useSend } from '../../api/use-send.ts';
import { dropItem, type Item } from '../../offline/copy.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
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
  const { id: itemId, sellerId, version, visibility, inCollection } = item;
  const takeOut = useSend('PATCH /v1/items/{itemId}', {
    refresh: [...ABOUT_ITEMS, 'GET /v1/items', 'GET /v1/me'],
  });
  const isInShop = useMe()?.sellers.some((shop) => shop.sellerId === sellerId) ?? false;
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
    if (error?.code === 'has_offers' && inCollection && visibility === 'private') return leave();
    // The answer to an earlier try got lost.
    if (error !== undefined && error.code !== 'not_found') {
      await choose({
        title: 'It was not deleted',
        text: `${name}: ${refusalText(remove.route, error).text}`,
        options: [{ value: 'ok', label: 'All right' }],
      });
      return;
    }
    await end(`${name} is deleted.`);
  }
  async function end(said: string): Promise<void> {
    onGone();
    await dropItem(itemId);
    toast(said);
    if (location.pathname === `${list}/${itemId}`) replace(list);
  }
  /** Both sides have to find what somebody has offered, so it can only leave the collection. */
  async function leave(): Promise<void> {
    const isSure = await ask({
      title: 'Take it out of your collection?',
      text: 'Somebody has made an offer for it, so we keep it for the two of you. Nobody sees it in your collection any more, and an open offer ends.',
      yes: 'Take it out',
      no: 'Keep it',
      careful: true,
    });
    if (!isSure) return;
    const body = { version, inCollection: false };
    const { error } = await takeOut.send({ path: { itemId }, body });
    const isOut = `${name} is not in your collection any more.`;
    // Without a shop it is in no list then.
    if (error === undefined) return isInShop ? toast(isOut) : end(isOut);
    await choose({
      title: 'It is still in your collection',
      text: `${name}: ${refusalText(takeOut.route, error).text}`,
      options: [{ value: 'ok', label: 'All right' }],
    });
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
