import type { DealSteps } from './deal-steps.ts';

/** How far a deal is, in one line of a list. The page of the deal has the same as circles. */
export function StepBar({ steps, done }: DealSteps) {
  return (
    <span className="step-bar">
      <span className="sr">{`Step ${done} of ${steps.length}: ${steps[done - 1]}`}</span>
      <span className="step-parts" aria-hidden="true">
        {steps.map((step, index) => (
          <span key={step} className={index < done ? 'done' : undefined} />
        ))}
      </span>
      {/* Where not all of them fit, only the one that was reached. */}
      <span className="step-names" aria-hidden="true">
        {steps.map((step, index) => (
          <span
            key={step}
            className={index === done - 1 ? 'done step-reached' : index < done ? 'done' : undefined}
          >
            {step}
          </span>
        ))}
      </span>
    </span>
  );
}
