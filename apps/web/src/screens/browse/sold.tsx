'use client';
import './browse.css';

import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { useSettings } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { soldDay } from '../../text/times.ts';

/** What was sold online lately, by all sellers. Without payments there is no such thing, and no word about it. */
export default function Sold() {
  const settings = useSettings();
  if (settings?.onlinePayments) {
    return (
      <Frame title="Sold online" back="/cards">
        <Sales />
      </Frame>
    );
  }
  return (
    <Frame title="Sold cards" back="/cards">
      {settings === undefined ? (
        <Loading />
      ) : (
        <Empty text="There is nothing here at the moment.">
          <Button kind="second" href="/cards">
            All cards
          </Button>
        </Empty>
      )}
    </Frame>
  );
}

function Sales() {
  const list = useList('GET /v1/feed', {});
  return (
    <Loaded by={list}>
      {(pages) => {
        const sales = pages.flatMap((page) => page.sales);
        if (sales.length === 0) return <Empty text="Nothing was sold yet." />;
        return (
          <>
            <ul className="rows">
              {sales.map((sale, index) => (
                // A sale has no id here, because it would lead to the people behind it.
                <CardRow
                  key={index}
                  item={sale}
                  hasBadges
                  href={
                    sale.card ? `/cards/${sale.card.id}` : `/boxes/${sale.sealedProduct?.id ?? ''}`
                  }
                >
                  <span className="line">
                    <b className="price">{money(sale.totalCents)}</b>
                    <span className="muted">
                      {soldDay(sale.soldOn)},{' '}
                      {sale.buyer ? `${sale.buyer.displayName} @${sale.buyer.handle}` : 'Anonymous'}
                    </span>
                  </span>
                </CardRow>
              ))}
            </ul>
            <More list={list} />
          </>
        );
      }}
    </Loaded>
  );
}
