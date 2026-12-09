import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultStep, secretsUsed } from '../../../engine/ScenarioEngine';
import { describeStep, STEP_TYPE_LABELS } from '../../../shared/describe';
import type { Environment } from '../../../shared/environment';
import type { StoredFileInfo } from '../../../shared/types';
import type { MenuCommand } from '../../../shared/menu';
import { stepsLabel } from '../../../shared/plural';
import { RUN_STATUS_LABELS, STEP_STATUS_LABELS, type RunDetail } from '../../../shared/run';
import {
  ASSERTION_TYPES,
  STEP_TYPES,
  WAIT_TYPES,
  stepTarget,
  type Scenario,
  type Step,
  type StepType,
} from '../../../shared/scenario.schema';
import { calledScenarioIds, scenarioCallers, wouldCreateLoop } from '../../../shared/scenarioRefs';
import { findScenario, updateScenario } from '../state/projectOps';
import type { ProjectStore } from '../state/useProjectStore';
import { KIND_ICON, stepKind } from './ProjectTree';
import { formatDuration, RUN_TONE, Screenshot } from './RunView';
import { StepForm, type CallableScenario } from './StepForm';
import { Alert, Badge } from './ui';

export interface ScenarioIssues {
  general: string[];
  steps: Map<number, string[]>;
}

export interface PropertiesPanelProps {
  store: ProjectStore;
  issues: Map<string, ScenarioIssues>;
  secrets: string[];
  files: StoredFileInfo[];
  environments: Environment[];
  projectEnvId: string | null;
  onProjectEnv(id: string | null): void;
  runDetails: Map<string, RunDetail>;
  running: boolean;
  legacyCount: number;
  onAddLegacy(): void;
  onCommand(command: MenuCommand, arg?: string): void;
  onOpenReport(runId: string): void;
  /** Zmiana wartości = ustaw fokus w polu nazwy (nowy scenariusz). */
  focusNameKey: number;
}

const GROUPS: { label: string; types: readonly StepType[] }[] = [
  {
    label: 'Akcje',
    types: STEP_TYPES.filter((t) => !(ASSERTION_TYPES as readonly string[]).includes(t) && !(WAIT_TYPES as readonly string[]).includes(t)),
  },
  { label: 'Oczekiwanie', types: WAIT_TYPES },
  { label: 'Weryfikacje (asercje)', types: ASSERTION_TYPES },
];

export function StepTypeSelect({ value, onChange, label }: { value: StepType; onChange(t: StepType): void; label: string }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value as StepType)} aria-label={label}>
      {GROUPS.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.types.map((t) => (
            <option key={t} value={t}>
              {STEP_TYPE_LABELS[t]}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Zmiana typu kroku z zachowaniem elementu, opisu i ustawień zaawansowanych. */
export function convertStep(step: Step, type: StepType): Step {
  const target = stepTarget(step);
  const next = defaultStep(type, target ?? undefined) as Record<string, unknown>;
  next['id'] = step.id;
  for (const key of ['description', 'page', 'timeoutMs', 'disabled'] as const) {
    if (step[key] !== undefined) next[key] = step[key];
  }
  if ('expected' in step && 'expected' in next && typeof step.expected === typeof next['expected']) next['expected'] = step.expected;
  if ('match' in step && 'match' in next) next['match'] = step.match;
  return next as Step;
}

function issuesFor(scenarioId: string, issues: Map<string, ScenarioIssues>) {
  return issues.get(scenarioId) ?? { general: [], steps: new Map<number, string[]>() };
}

// ---------------------------------------------------------------------------

function ProjectProperties(props: PropertiesPanelProps) {
  const { store, environments, projectEnvId, onProjectEnv, secrets, issues } = props;
  const { project, path, edit } = store;
  const missing = useMemo(() => {
    const names = new Set<string>();
    for (const s of project.scenarios) for (const n of secretsUsed(s)) if (!secrets.includes(n)) names.add(n);
    return [...names].sort();
  }, [project.scenarios, secrets]);
  const invalid = project.scenarios.filter((s) => {
    const i = issues.get(s.id);
    return i && (i.general.length || i.steps.size);
  });
  const steps = project.scenarios.reduce((n, s) => n + s.steps.length, 0);

  return (
    <div className="props-section">
      <h2 className="props-heading">▣ Projekt</h2>
      <label className="props-field">
        <span>Nazwa</span>
        <input
          className="input"
          value={project.name}
          aria-label="Nazwa projektu"
          onChange={(e) => edit((p) => ({ ...p, name: e.target.value }), { key: 'project:name' })}
        />
      </label>
      <label className="props-field">
        <span>Opis</span>
        <textarea
          className="input"
          rows={3}
          value={project.description ?? ''}
          aria-label="Opis projektu"
          onChange={(e) =>
            edit(
              (p) => {
                const { description: _d, ...rest } = p;
                return e.target.value ? { ...rest, description: e.target.value } : rest;
              },
              { key: 'project:description' },
            )
          }
        />
      </label>
      <label className="props-field">
        <span>Środowisko</span>
        <select className="input" value={projectEnvId ?? ''} onChange={(e) => onProjectEnv(e.target.value || null)} aria-label="Środowisko projektu">
          <option value="">— adres z nagrania —</option>
          {environments.map((env) => (
            <option key={env.id} value={env.id}>
              {env.name} ({env.baseUrl})
            </option>
          ))}
        </select>
        <small className="hint">Przypisanie jest lokalne (ten komputer). Adresy względne w scenariuszach są rozwijane względem adresu środowiska.</small>
      </label>
      <dl className="props-meta">
        <dt>Plik</dt>
        <dd className="mono break">{path ?? '— niezapisany —'}</dd>
        <dt>Scenariusze</dt>
        <dd>
          {project.scenarios.length} · {stepsLabel(steps)}
        </dd>
        <dt>ID</dt>
        <dd className="mono">{project.id}</dd>
      </dl>
      {invalid.length ? <Alert tone="warn">Scenariusze z błędami: {invalid.map((s) => s.name).join(', ')}. Projekt można zapisać po ich poprawieniu.</Alert> : null}
      {missing.length ? (
        <Alert tone="warn">
          Brakuje lokalnych sekretów: <span className="mono">{missing.join(', ')}</span> (Ustawienia → Sekrety).
        </Alert>
      ) : null}
      {props.legacyCount > 0 ? (
        <Alert tone="info">
          W bazie aplikacji są scenariusze z poprzedniej wersji ({props.legacyCount}).{' '}
          <button type="button" className="link-btn" onClick={props.onAddLegacy}>
            Dodaj je do projektu
          </button>
        </Alert>
      ) : null}
      <div className="row">
        <button type="button" className="btn" onClick={() => props.onCommand('file.newScenario')}>
          + Nowy scenariusz
        </button>
        <button type="button" className="btn" onClick={() => props.onCommand('file.import')}>
          Importuj…
        </button>
        <button type="button" className="btn" disabled={project.scenarios.length === 0} onClick={() => props.onCommand('file.export')}>
          Eksportuj…
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function LastRun({ run, onOpenReport }: { run: RunDetail; onOpenReport(id: string): void }) {
  const passed = run.steps.filter((s) => s.status === 'passed').length;
  return (
    <div className="props-run" data-run-status={run.status}>
      <div className="row">
        <Badge tone={RUN_TONE[run.status]}>{RUN_STATUS_LABELS[run.status]}</Badge>
        <span className="muted">
          {passed}/{run.stepCount} · {formatDuration(run.durationMs)}
        </span>
        <span className="spacer" />
        {run.status !== 'running' ? (
          <button type="button" className="link-btn" onClick={() => onOpenReport(run.id)}>
            Pełny raport
          </button>
        ) : null}
      </div>
      {run.error ? <div className="run-error">{run.error}</div> : null}
    </div>
  );
}

/** Powiązania przez krok „Wykonaj scenariusz”: kogo scenariusz wykonuje i kto go używa. */
function ScenarioLinks({ scenario, store }: { scenario: Scenario; store: ProjectStore }) {
  const { project, select } = store;
  const callers = scenarioCallers(scenario.id, project.scenarios);
  const called = calledScenarioIds(scenario)
    .map((id) => findScenario(project, id))
    .filter((s): s is Scenario => s !== undefined);
  if (callers.length === 0 && called.length === 0) return null;
  const links = (list: Scenario[]) =>
    list.map((s, i) => (
      <span key={s.id}>
        {i > 0 ? ', ' : ''}
        <button type="button" className="link-btn" onClick={() => select({ scenarioId: s.id, stepId: null })}>
          {s.name}
        </button>
      </span>
    ));
  return (
    <dl className="props-meta">
      {called.length ? (
        <>
          <dt>Wykonuje</dt>
          <dd>{links(called)}</dd>
        </>
      ) : null}
      {callers.length ? (
        <>
          <dt>Używany w</dt>
          <dd>{links(callers)}</dd>
        </>
      ) : null}
    </dl>
  );
}

function ScenarioProperties(props: PropertiesPanelProps & { scenario: Scenario }) {
  const { scenario, store, secrets, issues, projectEnvId, runDetails } = props;
  const [newType, setNewType] = useState<StepType>('click');
  const nameRef = useRef<HTMLInputElement>(null);
  const problems = issuesFor(scenario.id, issues);
  const missing = secretsUsed(scenario).filter((n) => !secrets.includes(n));
  const requiredFileIds = [...new Set(scenario.steps.flatMap((s) => s.type === 'upload' ? s.fileIds ?? [] : []))];
  const missingFiles = requiredFileIds.filter((id) => !props.files.some((file) => file.id === id));
  const run = runDetails.get(scenario.id);
  const relative = scenario.steps.some((s) => (s.type === 'navigate' && !/^https?:\/\//i.test(s.url)) || false);

  useEffect(() => {
    if (props.focusNameKey && store.selection.scenarioId === scenario.id) {
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [props.focusNameKey]);

  const set = (fn: (s: Scenario) => Scenario, key: string) => store.edit((p) => updateScenario(p, scenario.id, fn), { key: `scenario:${scenario.id}:${key}` });

  return (
    <div className="props-section">
      <h2 className="props-heading">▤ Scenariusz</h2>
      <label className="props-field">
        <span>Nazwa</span>
        <input ref={nameRef} className="input" value={scenario.name} aria-label="Nazwa scenariusza" onChange={(e) => set((s) => ({ ...s, name: e.target.value }), 'name')} />
      </label>
      <label className="props-field">
        <span>Opis</span>
        <textarea
          className="input"
          rows={2}
          value={scenario.description ?? ''}
          aria-label="Opis scenariusza"
          onChange={(e) =>
            set((s) => {
              const { description: _d, ...rest } = s;
              return e.target.value ? { ...rest, description: e.target.value } : rest;
            }, 'description')
          }
        />
      </label>
      <dl className="props-meta">
        <dt>Kroki</dt>
        <dd>{stepsLabel(scenario.steps.length)}</dd>
        {scenario.baseUrl ? (
          <>
            <dt>Nagrano na</dt>
            <dd className="mono break">{scenario.baseUrl}</dd>
          </>
        ) : null}
        <dt>ID</dt>
        <dd className="mono">{scenario.id}</dd>
      </dl>

      <ScenarioLinks scenario={scenario} store={store} />

      {run ? <LastRun run={run} onOpenReport={props.onOpenReport} /> : null}

      <div className="row">
        <button type="button" className="btn btn-play" disabled={props.running} onClick={() => props.onCommand('run.play')}>
          ▶ Odtwórz
        </button>
        <button type="button" className="btn" onClick={() => props.onCommand('edit.duplicate')}>
          Duplikuj
        </button>
        <button type="button" className="btn" onClick={() => props.onCommand('file.export')}>
          Eksportuj…
        </button>
        <button type="button" className="btn btn-danger" onClick={() => props.onCommand('edit.delete')}>
          Usuń
        </button>
      </div>

      {problems.general.length ? <Alert tone="warn">{problems.general.join(' · ')}</Alert> : null}
      {problems.steps.size ? (
        <Alert tone="warn">
          Błędy w krokach: {[...problems.steps.keys()].map((i) => i + 1).join(', ')}. Zaznacz krok w drzewku, aby go poprawić.
        </Alert>
      ) : null}
      {missing.length ? (
        <Alert tone="warn">
          Brakuje lokalnych sekretów: <span className="mono">{missing.join(', ')}</span>. Ustaw je w Ustawieniach → Sekrety.
        </Alert>
      ) : null}
      {missingFiles.length ? (
        <Alert tone="warn">
          Brakuje plików w lokalnym FileStore: <span className="mono">{missingFiles.join(', ')}</span>. Dodaj je w Ustawieniach → FileStore.
        </Alert>
      ) : null}
      {relative && !projectEnvId ? (
        scenario.baseUrl ? (
          <Alert tone="info">
            Projekt nie ma środowiska – odtwarzanie użyje adresu z nagrania <span className="mono">{scenario.baseUrl}</span>.
          </Alert>
        ) : (
          <Alert tone="warn">Scenariusz używa adresów względnych – przypisz projektowi środowisko testowe.</Alert>
        )
      ) : null}

      <div className="props-add">
        <StepTypeSelect value={newType} onChange={setNewType} label="Typ nowego kroku" />
        <button type="button" className="btn btn-primary" onClick={() => props.onCommand('insert.step', newType)}>
          + Dodaj krok
        </button>
      </div>
      <p className="hint">Kroki najszybciej dodasz nagrywając (● w przyborniku, F9). Weryfikacje dodaje narzędzie 🔍, oczekiwanie – ⏱.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Wyniki kroków wywołanego scenariusza (ostatni przebieg). */
function ChildResults({ items }: { items: NonNullable<RunDetail['steps'][number]['children']> }) {
  const failed = items.find((c) => c.status === 'failed');
  const passed = items.filter((c) => c.status === 'passed').length;
  return (
    <details className="props-children" open={failed !== undefined}>
      <summary>
        Kroki scenariusza: {passed}/{items.length} OK{failed ? ` · błąd w kroku ${failed.path}` : ''}
      </summary>
      <ol className="child-steps">
        {items.map((c) => (
          <li key={c.path} className={`child-step result-${c.status}`} style={{ paddingLeft: `${(c.depth - 1) * 14}px` }}>
            <span className="step-no">{c.path}</span> {c.description} <span className="muted">· {STEP_STATUS_LABELS[c.status]}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function StepProperties(props: PropertiesPanelProps & { scenario: Scenario; step: Step; index: number }) {
  const { scenario, step, index, store, secrets, issues, runDetails } = props;
  const [newType, setNewType] = useState<StepType>('assertVisible');
  const stepIssues = issuesFor(scenario.id, issues).steps.get(index) ?? [];
  const run = runDetails.get(scenario.id);
  const result = run?.steps.find((r) => r.stepId === step.id);
  const kind = stepKind(step);
  const { project } = store;
  const nameOf = (id: string) => findScenario(project, id)?.name;
  const callable = useMemo<CallableScenario[]>(
    () =>
      step.type === 'runScenario'
        ? project.scenarios
            .filter((s) => s.id !== scenario.id)
            .map((s) => ({ id: s.id, name: s.name, steps: s.steps.length, loop: wouldCreateLoop(scenario.id, s.id, project.scenarios) }))
        : [],
    [step.type, project.scenarios, scenario.id],
  );

  const replace = (next: Step, key: string) =>
    store.edit((p) => updateScenario(p, scenario.id, (s) => ({ ...s, steps: s.steps.map((x) => (x.id === step.id ? next : x)) })), {
      key: `step:${step.id}:${key}`,
    });

  return (
    <div className="props-section">
      <h2 className="props-heading">
        <span className={`tree-kind kind-${kind}`}>{KIND_ICON[kind]}</span> Krok {index + 1}
        <span className="muted"> · {scenario.name}</span>
      </h2>
      <p className="step-summary">{step.description?.trim() || describeStep(step, nameOf)}</p>

      <label className="props-field">
        <span>Typ kroku</span>
        <StepTypeSelect
          value={step.type}
          label="Typ kroku"
          onChange={(type) => {
            if (type !== step.type) replace(convertStep(step, type), 'type');
          }}
        />
      </label>

      {stepIssues.map((m) => (
        <div key={m} className="step-issue">
          {m}
        </div>
      ))}

      {result && result.status !== 'pending' ? (
        <div className={`props-result result-${result.status}`}>
          <strong>Ostatni przebieg: {STEP_STATUS_LABELS[result.status]}</strong>
          {result.durationMs !== null ? <span className="muted"> · {formatDuration(result.durationMs)}</span> : null}
          {result.message ? <div className={result.status === 'failed' ? 'run-error' : 'hint'}>{result.message}</div> : null}
          {result.warnings.map((w, i) => (
            <div key={i} className="inline-msg inline-warn">
              ⚠ {w}
            </div>
          ))}
          {result.screenshot && run ? <Screenshot runId={run.id} file={result.screenshot} /> : null}
        </div>
      ) : null}

      {result?.children?.length ? <ChildResults items={result.children} /> : null}

      <StepForm
        key={step.id}
        step={step}
        secrets={secrets}
        files={props.files}
        scenarios={callable}
        onOpenScenario={(id) => store.select({ scenarioId: id, stepId: null })}
        onChange={(s) => replace(s, 'form')}
      />

      <div className="row">
        <button type="button" className="btn btn-play" disabled={props.running} onClick={() => props.onCommand('run.playStep')} title="F10">
          ▶ Wykonaj krok
        </button>
        <button type="button" className="btn" disabled={props.running} onClick={() => props.onCommand('run.playFrom')} title="F6">
          Odtwórz od tego kroku
        </button>
        <button type="button" className="btn" disabled={props.running} onClick={() => props.onCommand('run.playTo')} title="Shift+F6">
          Odtwórz do tego kroku
        </button>
      </div>
      <div className="row">
        <button type="button" className="btn btn-small" onClick={() => props.onCommand('edit.duplicate')}>
          Duplikuj
        </button>
        <button type="button" className="btn btn-small" onClick={() => props.onCommand('step.toggle')}>
          {step.disabled ? 'Włącz krok' : 'Pomiń krok'}
        </button>
        <button type="button" className="btn btn-small btn-danger" onClick={() => props.onCommand('edit.delete')}>
          Usuń krok
        </button>
      </div>
      <div className="props-add">
        <StepTypeSelect value={newType} onChange={setNewType} label="Typ nowego kroku" />
        <button type="button" className="btn" onClick={() => props.onCommand('insert.step', newType)}>
          + Wstaw poniżej
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function PropertiesPanel(props: PropertiesPanelProps) {
  const { project, selection } = props.store;
  const scenario = findScenario(project, selection.scenarioId);
  const index = scenario && selection.stepId ? scenario.steps.findIndex((s) => s.id === selection.stepId) : -1;
  const step = scenario && index >= 0 ? scenario.steps[index] : undefined;

  return (
    <div className="props-panel" aria-label="Właściwości">
      <div className="panel-title">
        <span>Właściwości</span>
      </div>
      <div className="props-body">
        {scenario && step ? (
          <StepProperties {...props} scenario={scenario} step={step} index={index} />
        ) : scenario ? (
          <ScenarioProperties {...props} scenario={scenario} />
        ) : (
          <ProjectProperties {...props} />
        )}
      </div>
    </div>
  );
}
