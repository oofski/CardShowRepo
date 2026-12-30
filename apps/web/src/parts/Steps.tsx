import { Icon } from './icons.tsx';

interface StepsProps {
  /** Such as Sent, Accepted, Sold at the booth. */
  steps: readonly string[];
  /** How many of them are done. */
  done: number;
}

/** How far something is. */
export function Steps({ steps, done }: StepsProps) {
  return (
    <ol className="steps">
      {steps.map((step, index) => (
        <li key={step} aria-current={index === done - 1 ? 'step' : undefined}>
          <span className={index < done ? 'dot done' : 'dot'}>
            {index < done && <Icon name="check" />}
          </span>
          {step}
          <span className="sr">{index < done ? ', done' : ', not yet'}</span>
        </li>
      ))}
    </ol>
  );
}
