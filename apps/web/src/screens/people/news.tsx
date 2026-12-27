'use client';
import { useEffect } from 'react';

import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { chooseShop, useMe } from '../../person.tsx';
import { Link, replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';
import { timeText } from '../../text/times.ts';
import { type News, newsAddress } from './news-address.ts';
import { PhoneNews } from './PhoneNews.tsx';

/** As many as one request takes. */
const MOST_SEEN = 100;

export default function NewsPage() {
  const list = useList('GET /v1/notifications', {});
  const read = useSend('POST /v1/notifications/read', {
    refresh: ['GET /v1/notifications', 'GET /v1/notifications/count'],
  });
  const shops = useMe()?.sellers ?? [];
  const all = list.data?.flatMap(({ notifications }) => notifications) ?? [];
  const unread = all.filter(({ isRead }) => !isRead);

  /** With the count that they have seen: what has come since stays new. */
  const seen = (some: readonly News[]) => ({ seen: some.map(({ id, count }) => ({ id, count })) });
  const markAll = () =>
    read.send({
      body: !list.hasMore && unread.length <= MOST_SEEN ? seen(unread) : { all: true },
    });
  /** Before the page opens: it is about the shop that is chosen then. */
  const note = async (news: News) => {
    const { sellerId, isRead } = news;
    if (shops.some((shop) => shop.sellerId === sellerId)) chooseShop(sellerId ?? '');
    if (!isRead) await read.send({ body: seen([news]) });
  };
  const isLooking = useTapped(all, list.isLoading, note);

  if (isLooking) {
    return (
      <Frame title="News" back="/cards">
        <Loading onAgain={list.reload} />
      </Frame>
    );
  }
  const shopOf = ({ sellerId }: News) =>
    shops.length > 1
      ? shops.find((shop) => shop.sellerId === sellerId)?.seller.displayName
      : undefined;
  return (
    <Frame title="News" back="/cards">
      <div className="narrow stack">
        <PhoneNews isShort />
        <Loaded by={list}>
          {() =>
            all.length === 0 ? (
              <Empty text="No news." />
            ) : (
              <>
                {unread.length > 0 && (
                  <Button isBusy={read.isSending} onTap={markAll}>
                    Mark all as read
                  </Button>
                )}
                <Refused by={read} onAgain={markAll} />
                <ul className="rows">
                  {all.map((news) => (
                    <NewsRow key={news.id} news={news} shop={shopOf(news)} onTap={note} />
                  ))}
                </ul>
                <More list={list} />
              </>
            )
          }
        </Loaded>
      </div>
    </Frame>
  );
}

/** /news?id= comes from a tap on a message of the phone, and leads on to what the message was about. */
function useTapped(
  all: readonly News[],
  isLoading: boolean,
  note: (news: News) => Promise<void>,
): boolean {
  const id = useAddress().query.get('id');
  const news = all.find((one) => one.id === id);
  const address = news && newsAddress(news);
  // It can be older than the first page, or have nothing to open. Then the list is the answer.
  const isOver = id !== null && !isLoading && address === undefined;
  useEffect(() => {
    if (news !== undefined && address !== undefined) {
      run(() => note(news));
      replace(address);
    } else if (isOver) replace('/news');
    // Once for each message, and not when the list has changed.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [id, address, isOver]);
  return id !== null;
}

interface NewsRowProps {
  news: News;
  /** Only for somebody who works for several. */
  shop: string | undefined;
  onTap: (news: News) => Promise<void>;
}

function NewsRow({ news, shop, onTap }: NewsRowProps) {
  const { text, title, happenedAt, isRead } = news;
  const address = newsAddress(news);
  const inside = (
    <>
      <span className="row-text">
        {isRead ? <span>{text}</span> : <b>{text}</b>}
        {title !== null && <span className="muted">{title}</span>}
        <span className="muted">
          {shop !== undefined && `For ${shop} · `}
          {timeText(happenedAt)}
        </span>
      </span>
      {!isRead && <Badge kind="good">New</Badge>}
    </>
  );
  return (
    <li className="row">
      {address === undefined ? (
        <div className="row-main">{inside}</div>
      ) : (
        <Link className="row-main" href={address} onClick={() => run(() => onTap(news))}>
          {inside}
          <Icon name="next" />
        </Link>
      )}
    </li>
  );
}
