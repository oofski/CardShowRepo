import type { Cut } from '../../api/schema.ts';
import { Picture } from '../../parts/Picture.tsx';

/** What the sheets that open from a list show of a card. */
export interface CardLook {
  name: string;
  /** 2023 Donruss Optic Preview #311 Pink, PSA 10. Missing while only the text of the API is known. */
  about?: string;
  photo: string | null;
  cut: Cut | undefined;
  number: string | undefined;
}

/** Small, beside its name. */
export const CardLine = ({ card }: { card: CardLook }) => (
  <div className="answer-card">
    <Picture
      src={card.photo}
      cut={card.cut}
      number={card.number}
      isNumberSaid={card.about !== undefined}
    />
    <p>
      <b>{card.name}</b>
      {card.about !== undefined && <span className="muted">{card.about}</span>}
    </p>
  </div>
);
