import type { RecordedStep } from '../../../shared/recording';
import { describeStep } from '../../../shared/describe';
import { isAssertion } from '../../../shared/scenario.schema';

export function StepList({ steps, emptyText }: { steps: RecordedStep[]; emptyText: string }) {
  if (steps.length === 0) return <p className="hint">{emptyText}</p>;
  return (
    <ol className="steps">
      {steps.map(({ step, warnings }, index) => (
        <li key={step.id} className={`step${isAssertion(step) ? ' step-assert' : ''}${warnings.length ? ' step-warn' : ''}`}>
          <span className="step-no">{index + 1}</span>
          <div className="step-body">
            <div className="step-text">
              {describeStep(step)}
              {step.page ? <span className="tag">{step.page}</span> : null}
            </div>
            {warnings.map((w) => (
              <div key={w.code} className="step-warning">
                ⚠ {w.message}
              </div>
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}
