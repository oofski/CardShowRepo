import { useId } from 'react';

/** What it is about, and the number. */
export type Fact = readonly [name: string, value: string];

interface FactsProps {
  title: string;
  facts: readonly Fact[];
  /** For its place on the page. */
  className?: string;
  children?: React.ReactNode;
}

/** A few numbers below each other. Without one of them the whole part is not there. */
export function Facts({ title, facts, className = '', children }: FactsProps) {
  const id = useId();
  if (facts.length === 0) return null;
  return (
    <section className={className} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <dl className="market-list">
        {facts.map(([name, value], index) => (
          // Two sales of one day can have the same price.
          <div key={index}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </section>
  );
}
