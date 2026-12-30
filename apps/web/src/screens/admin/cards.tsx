'use client';
import { useList } from '../../api/use-answer.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { replace, useAddress } from '../../router.tsx';

const hrefOf = (state: 'typed' | 'all', q: string) =>
  `/admin/cards?state=${state}${q === '' ? '' : `&q=${encodeURIComponent(q)}`}`;

/** The cards that everybody can use. Those that a seller has typed in are first, until somebody has checked them. */
export default function Cards() {
  const { query } = useAddress();
  const state = query.get('state') === 'all' ? 'all' : 'typed';
  const q = query.get('q') ?? '';
  const list = useList('GET /v1/admin/cards', { query: { state, ...(q !== '' && { q }) } });
  const cards = list.data?.flatMap((page) => page.cards) ?? [];
  return (
    <Frame title="Cards of the catalog" back="/admin">
      <div className="narrow stack">
        <SearchField
          label="Search the catalog"
          placeholder="Player, year, set, number"
          value={q}
          onSearch={(words) => replace(hrefOf(state, words))}
        />
        <Chips
          label="Which cards"
          isPlain
          isWrapped
          chips={[
            {
              label: 'Not checked yet',
              isOn: state === 'typed',
              onTap: () => replace(hrefOf('typed', q)),
            },
            { label: 'All', isOn: state === 'all', onTap: () => replace(hrefOf('all', q)) },
          ]}
        />
        <Loaded by={list}>
          {() =>
            cards.length === 0 ? (
              <Empty
                text={
                  q === ''
                    ? 'Every card is checked.'
                    : 'No card fits. Try whole words, or fewer words.'
                }
              />
            ) : (
              <>
                <ul className="rows">
                  {cards.map(({ card, typedBy, items }) => (
                    <CardRow key={card.id} item={{ card }} href={`/admin/cards/${card.id}`}>
                      <span className="muted">
                        {items} {items === 1 ? 'copy' : 'copies'}
                        {typedBy && ` · typed in by @${typedBy.handle}`}
                      </span>
                    </CardRow>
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
