import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import { describeStep } from '../../../shared/describe';
import type { MenuCommand } from '../../../shared/menu';
import type { RecordedStep } from '../../../shared/recording';
import type { StepResult } from '../../../shared/run';
import { isAssertion, isWait, type Scenario, type Step } from '../../../shared/scenario.schema';
import { stepsLabel } from '../../../shared/plural';
import { call } from '../api';
import { moveScenario, moveStepTo } from '../state/projectOps';
import type { ProjectStore, Selection } from '../state/useProjectStore';

/** Wyniki ostatniego przebiegu scenariusza (na żywo w trakcie odtwarzania). */
export interface ScenarioRunState {
  status: 'running' | 'passed' | 'failed' | 'aborted' | 'error';
  steps: Map<string, StepResult['status']>;
  currentStepId: string | null;
}

/** Bieżące nagranie: kroki trafią do scenariusza po zatrzymaniu (pokazywane w drzewie na żywo). */
export interface RecordingTarget {
  scenarioId: string;
  afterStepId: string | null;
  steps: RecordedStep[];
}

export interface ProjectTreeProps {
  store: ProjectStore;
  issues: Map<string, { general: string[]; steps: Map<number, string[]> }>;
  runs: Map<string, ScenarioRunState>;
  recording: RecordingTarget | null;
  filterRef: RefObject<HTMLInputElement | null>;
  onCommand(command: MenuCommand, arg?: string): void;
}

const STATUS_ICON: Record<StepResult['status'], string> = {
  pending: '',
  running: '▶',
  passed: '✓',
  failed: '✕',
  skipped: '↷',
  notRun: '·',
};

const SCENARIO_ICON: Record<ScenarioRunState['status'], string> = {
  running: '▶',
  passed: '✓',
  failed: '✕',
  aborted: '■',
  error: '!',
};

export function stepKind(step: Step): 'assert' | 'wait' | 'action' | 'call' {
  return isAssertion(step) ? 'assert' : isWait(step) ? 'wait' : step.type === 'runScenario' ? 'call' : 'action';
}

export const KIND_ICON = { assert: '🔍', wait: '⏱', action: '▸', call: '↪' } as const;

type Row =
  | { kind: 'project' }
  | { kind: 'scenario'; scenario: Scenario }
  | { kind: 'step'; scenario: Scenario; step: Step; index: number; nested: boolean }
  | { kind: 'recorded'; scenario: Scenario; recorded: RecordedStep; index: number };

type Drag = { kind: 'step'; scenarioId: string; stepId: string } | { kind: 'scenario'; scenarioId: string };
type Drop = { scenarioId: string; index: number; kind: 'step' | 'scenario' };

export function ProjectTree({ store, issues, runs, recording, filterRef, onCommand }: ProjectTreeProps) {
  const { project, selection, select, edit, dirty } = store;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Zaznaczony scenariusz jest zawsze rozwinięty (np. po wstawieniu kroku z menu).
  useEffect(() => {
    if (selection.stepId && selection.scenarioId && collapsed.has(selection.scenarioId)) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(selection.scenarioId!);
        return next;
      });
    }
  }, [selection.scenarioId, selection.stepId]);

  // Przewinięcie do zaznaczonego wiersza.
  useEffect(() => {
    listRef.current?.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [selection.scenarioId, selection.stepId]);

  const q = query.trim().toLowerCase();
  const nameOf = useMemo(() => {
    const names = new Map(project.scenarios.map((s) => [s.id, s.name]));
    return (id: string) => names.get(id);
  }, [project.scenarios]);
  const rows = useMemo(() => {
    const out: Row[] = [{ kind: 'project' }];
    for (const scenario of project.scenarios) {
      const descriptions = scenario.steps.map((s) => (s.description?.trim() || describeStep(s, nameOf)).toLowerCase());
      const nameHit = !q || scenario.name.toLowerCase().includes(q);
      const stepHits = q ? scenario.steps.filter((_, i) => descriptions[i]!.includes(q)) : [];
      if (!nameHit && stepHits.length === 0) continue;
      out.push({ kind: 'scenario', scenario });
      if (collapsed.has(scenario.id) && !q) continue;
      const pending = recording?.scenarioId === scenario.id ? recording : null;
      const pushRecorded = () =>
        pending?.steps.forEach((recorded, index) => out.push({ kind: 'recorded', scenario, recorded, index }));
      if (pending && pending.afterStepId === null && scenario.steps.length === 0) pushRecorded();
      let lastAction: Step | null = null;
      scenario.steps.forEach((step, index) => {
        const kind = stepKind(step);
        if (!q || nameHit || descriptions[index]!.includes(q)) {
          // Weryfikacje i oczekiwania po akcji są wcięte – „w tym kroku powinno być…”.
          out.push({ kind: 'step', scenario, step, index, nested: (kind === 'assert' || kind === 'wait') && lastAction !== null });
        }
        if (kind === 'action' || kind === 'call') lastAction = step;
        if (pending && (pending.afterStepId === step.id || (pending.afterStepId === null && index === scenario.steps.length - 1))) pushRecorded();
      });
    }
    return out;
  }, [project.scenarios, collapsed, q, recording, nameOf]);

  const isSelected = (row: Row): boolean => {
    if (row.kind === 'project') return selection.scenarioId === null;
    if (row.kind === 'scenario') return selection.scenarioId === row.scenario.id && selection.stepId === null;
    if (row.kind === 'step') return selection.stepId === row.step.id;
    return false;
  };

  const selectionOf = (row: Row): Selection | null => {
    switch (row.kind) {
      case 'project':
        return { scenarioId: null, stepId: null };
      case 'scenario':
        return { scenarioId: row.scenario.id, stepId: null };
      case 'step':
        return { scenarioId: row.scenario.id, stepId: row.step.id };
      default:
        return null;
    }
  };

  const toggle = (id: string, open?: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      const shouldOpen = open ?? next.has(id);
      if (shouldOpen) next.delete(id);
      else next.add(id);
      return next;
    });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const selectable = rows.filter((r) => r.kind !== 'recorded');
    const current = selectable.findIndex(isSelected);
    const move = (delta: number) => {
      const target = selectable[Math.max(0, Math.min(selectable.length - 1, current + delta))];
      const sel = target ? selectionOf(target) : null;
      if (sel) select(sel);
    };
    switch (e.key) {
      case 'ArrowDown':
        if (e.altKey) return; // Alt+↓ – przeniesienie kroku (menu)
        e.preventDefault();
        move(1);
        return;
      case 'ArrowUp':
        if (e.altKey) return;
        e.preventDefault();
        move(-1);
        return;
      case 'ArrowLeft':
        e.preventDefault();
        if (selection.stepId && selection.scenarioId) select({ scenarioId: selection.scenarioId, stepId: null });
        else if (selection.scenarioId) toggle(selection.scenarioId, false);
        return;
      case 'ArrowRight':
        e.preventDefault();
        if (selection.scenarioId && !selection.stepId) toggle(selection.scenarioId, true);
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        onCommand('edit.delete');
        return;
      case 'Home':
        e.preventDefault();
        move(-selectable.length);
        return;
      case 'End':
        e.preventDefault();
        move(selectable.length);
        return;
    }
  };

  const contextMenu = async (row: Row) => {
    const sel = selectionOf(row);
    if (!sel) return;
    select(sel);
    type Item = { id: MenuCommand; label: string; accelerator?: string; enabled?: boolean } | { separator: true };
    const sep = { separator: true } as const;
    let items: Item[];
    if (row.kind === 'project') {
      items = [
        { id: 'file.newScenario', label: 'Nowy scenariusz', accelerator: 'CmdOrCtrl+N' },
        { id: 'file.import', label: 'Importuj scenariusze…' },
        { id: 'file.export', label: 'Eksportuj scenariusze…', enabled: project.scenarios.length > 0 },
        sep,
        { id: 'run.playAll', label: 'Odtwórz wszystkie scenariusze', enabled: project.scenarios.length > 0 },
        sep,
        { id: 'edit.paste', label: 'Wklej scenariusz' },
        { id: 'file.save', label: 'Zapisz projekt', accelerator: 'CmdOrCtrl+S' },
      ];
    } else if (row.kind === 'scenario') {
      items = [
        { id: 'run.play', label: '▶ Odtwórz scenariusz', accelerator: 'F5' },
        { id: 'run.record', label: '● Nagrywaj do scenariusza', accelerator: 'F9' },
        sep,
        { id: 'insert.verify', label: '🔍 Dodaj weryfikację…' },
        { id: 'insert.wait', label: '⏱ Dodaj oczekiwanie' },
        sep,
        { id: 'edit.copy', label: 'Kopiuj', accelerator: 'CmdOrCtrl+C' },
        { id: 'edit.paste', label: 'Wklej', accelerator: 'CmdOrCtrl+V' },
        { id: 'edit.duplicate', label: 'Duplikuj', accelerator: 'CmdOrCtrl+D' },
        { id: 'file.export', label: 'Eksportuj…' },
        sep,
        { id: 'edit.delete', label: 'Usuń scenariusz' },
      ];
    } else {
      const disabled = row.kind === 'step' && row.step.disabled;
      items = [
        { id: 'run.playStep', label: 'Wykonaj ten krok', accelerator: 'F10' },
        { id: 'run.playFrom', label: 'Odtwórz od tego kroku', accelerator: 'F6' },
        { id: 'run.playTo', label: 'Odtwórz do tego kroku', accelerator: 'Shift+F6' },
        { id: 'run.record', label: '● Nagrywaj po tym kroku', accelerator: 'F9' },
        sep,
        { id: 'insert.verify', label: '🔍 Dodaj weryfikację po kroku…' },
        { id: 'insert.wait', label: '⏱ Dodaj oczekiwanie po kroku' },
        sep,
        { id: 'edit.cut', label: 'Wytnij', accelerator: 'CmdOrCtrl+X' },
        { id: 'edit.copy', label: 'Kopiuj', accelerator: 'CmdOrCtrl+C' },
        { id: 'edit.paste', label: 'Wklej poniżej', accelerator: 'CmdOrCtrl+V' },
        { id: 'edit.duplicate', label: 'Duplikuj', accelerator: 'CmdOrCtrl+D' },
        { id: 'step.toggle', label: disabled ? 'Włącz krok' : 'Pomiń krok przy odtwarzaniu', accelerator: 'CmdOrCtrl+/' },
        sep,
        { id: 'edit.delete', label: 'Usuń krok' },
      ];
    }
    const { id } = await call('app:contextMenu', { items });
    if (id) onCommand(id as MenuCommand);
  };

  // ------------------------------------------------------------ przeciąganie
  const onDragOver = (e: DragEvent, row: Row) => {
    if (!drag) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    if (drag.kind === 'scenario') {
      if (row.kind !== 'scenario') return;
      e.preventDefault();
      const index = project.scenarios.findIndex((s) => s.id === row.scenario.id);
      setDrop({ kind: 'scenario', scenarioId: row.scenario.id, index: after ? index + 1 : index });
      return;
    }
    if (row.kind === 'scenario') {
      e.preventDefault();
      setDrop({ kind: 'step', scenarioId: row.scenario.id, index: after ? 0 : row.scenario.steps.length });
    } else if (row.kind === 'step') {
      e.preventDefault();
      setDrop({ kind: 'step', scenarioId: row.scenario.id, index: after ? row.index + 1 : row.index });
    }
  };

  const onDrop = () => {
    if (drag && drop) {
      if (drag.kind === 'scenario' && drop.kind === 'scenario') {
        const from = project.scenarios.findIndex((s) => s.id === drag.scenarioId);
        edit((p) => moveScenario(p, drag.scenarioId, drop.index > from ? drop.index - 1 : drop.index));
      } else if (drag.kind === 'step' && drop.kind === 'step') {
        const from = project.scenarios.find((s) => s.id === drag.scenarioId)?.steps.findIndex((s) => s.id === drag.stepId) ?? -1;
        const index = drag.scenarioId === drop.scenarioId && drop.index > from ? drop.index - 1 : drop.index;
        edit((p) => moveStepTo(p, drag.scenarioId, drag.stepId, drop.scenarioId, index), {
          select: { scenarioId: drop.scenarioId, stepId: drag.stepId },
        });
      }
    }
    setDrag(null);
    setDrop(null);
  };

  const dropClass = (row: Row): string => {
    if (!drop) return '';
    if (drop.kind === 'scenario' && row.kind === 'scenario') {
      const index = project.scenarios.findIndex((s) => s.id === row.scenario.id);
      if (drop.index === index) return ' drop-before';
      if (drop.index === index + 1) return ' drop-after';
      return '';
    }
    if (drop.kind === 'step' && row.kind === 'step' && row.scenario.id === drop.scenarioId) {
      if (drop.index === row.index) return ' drop-before';
      if (drop.index === row.index + 1 && row.index === row.scenario.steps.length - 1) return ' drop-after';
    }
    if (drop.kind === 'step' && row.kind === 'scenario' && row.scenario.id === drop.scenarioId && row.scenario.steps.length === 0) return ' drop-into';
    return '';
  };

  const renderRow = (row: Row, i: number) => {
    const selected = isSelected(row);
    const key = row.kind === 'project' ? 'project' : row.kind === 'scenario' ? row.scenario.id : row.kind === 'step' ? row.step.id : `rec-${row.index}`;
    const common = {
      'aria-selected': selected,
      onDragOver: (e: DragEvent) => onDragOver(e, row),
      onDrop,
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault();
        void contextMenu(row);
      },
    };

    if (row.kind === 'project') {
      return (
        <div key={key} {...common} role="treeitem" className={`tree-row tree-project${selected ? ' selected' : ''}`} onClick={() => select({ scenarioId: null, stepId: null })}>
          <span className="tree-icon">▣</span>
          <span className="tree-label">{project.name}</span>
          {dirty ? <span className="tree-dirty" title="Niezapisane zmiany">●</span> : null}
          <span className="tree-meta">{project.scenarios.length}</span>
        </div>
      );
    }

    if (row.kind === 'scenario') {
      const s = row.scenario;
      const open = !collapsed.has(s.id) || !!q;
      const run = runs.get(s.id);
      const problems = issues.get(s.id);
      const invalid = !!problems && (problems.general.length > 0 || problems.steps.size > 0);
      return (
        <div
          {...common}
          role="treeitem"
          aria-expanded={open}
          data-scenario={s.name}
          className={`tree-row tree-scenario${selected ? ' selected' : ''}${invalid ? ' invalid' : ''}${dropClass(row)}`}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            setDrag({ kind: 'scenario', scenarioId: s.id });
          }}
          onDragEnd={() => {
            setDrag(null);
            setDrop(null);
          }}
          onClick={() => select({ scenarioId: s.id, stepId: null })}
        >
          <button
            type="button"
            className="tree-twisty"
            tabIndex={-1}
            aria-label={open ? 'Zwiń' : 'Rozwiń'}
            onClick={(e) => {
              e.stopPropagation();
              toggle(s.id);
            }}
          >
            {open ? '▾' : '▸'}
          </button>
          <span className="tree-icon">▤</span>
          <span className="tree-label">{s.name}</span>
          {invalid ? <span className="tree-flag" title="Scenariusz zawiera błędy">!</span> : null}
          {run ? (
            <span className={`tree-status status-${run.status}`} title={`Ostatni przebieg: ${run.status}`}>
              {SCENARIO_ICON[run.status]}
            </span>
          ) : null}
          <span className="tree-meta">{stepsLabel(s.steps.length)}</span>
        </div>
      );
    }

    if (row.kind === 'recorded') {
      const kind = stepKind(row.recorded.step);
      return (
        <div key={key} className="tree-row tree-step tree-recorded" title="Krok nagrywany – trafi do scenariusza po zatrzymaniu nagrywania">
          <span className="tree-no">●</span>
          <span className={`tree-kind kind-${kind}`}>{KIND_ICON[kind]}</span>
          <span className="tree-label">{describeStep(row.recorded.step)}</span>
        </div>
      );
    }

    const { step, scenario, index } = row;
    const kind = stepKind(step);
    const run = runs.get(scenario.id);
    const status = run?.steps.get(step.id);
    const current = run?.currentStepId === step.id;
    const stepIssues = issues.get(scenario.id)?.steps.get(index);
    return (
      <div
        {...common}
        role="treeitem"
        data-step-index={index}
        className={[
          'tree-row tree-step',
          `kind-${kind}`,
          row.nested ? 'nested' : '',
          selected ? 'selected' : '',
          step.disabled ? 'disabled' : '',
          stepIssues ? 'invalid' : '',
          current ? 'current' : '',
        ].join(' ') + dropClass(row)}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          setDrag({ kind: 'step', scenarioId: scenario.id, stepId: step.id });
        }}
        onDragEnd={() => {
          setDrag(null);
          setDrop(null);
        }}
        onClick={() => select({ scenarioId: scenario.id, stepId: step.id })}
        onDoubleClick={() => {
          // Dwuklik na „Wykonaj scenariusz” przechodzi do wywoływanego scenariusza.
          if (step.type === 'runScenario' && nameOf(step.scenarioId) !== undefined) select({ scenarioId: step.scenarioId, stepId: null });
        }}
        title={stepIssues?.join('\n') ?? (step.type === 'runScenario' ? 'Dwuklik: przejdź do scenariusza' : undefined)}
      >
        <span className="tree-no">{index + 1}</span>
        <span className={`tree-kind kind-${kind}`}>{KIND_ICON[kind]}</span>
        <span className="tree-label">{step.description?.trim() || describeStep(step, nameOf)}</span>
        {step.page ? <span className="tag">{step.page}</span> : null}
        {stepIssues ? <span className="tree-flag">!</span> : null}
        {status && status !== 'pending' ? <span className={`tree-status step-${status}`}>{STATUS_ICON[status]}</span> : null}
      </div>
    );
  };

  return (
    <div className="tree-panel">
      <div className="panel-title">
        <span>Projekt</span>
        <span className="spacer" />
        <button type="button" className="icon-btn small" title="Nowy scenariusz (Ctrl+N)" aria-label="Nowy scenariusz" onClick={() => onCommand('file.newScenario')}>
          +
        </button>
      </div>
      <div className="tree-search">
        <input
          ref={filterRef}
          className="input"
          placeholder="Szukaj w projekcie…"
          aria-label="Szukaj w projekcie"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setQuery('');
              listRef.current?.focus();
            }
          }}
        />
      </div>
      <div ref={listRef} className="tree" role="tree" aria-label="Scenariusze projektu" tabIndex={0} onKeyDown={onKeyDown} onDragLeave={() => setDrop(null)}>
        {rows.map(renderRow)}
        {project.scenarios.length === 0 ? (
          <p className="hint pad">Projekt jest pusty. Otwórz testowaną aplikację w przeglądarce i naciśnij ● (Nagrywaj, F9) albo dodaj scenariusz przyciskiem +.</p>
        ) : null}
      </div>
    </div>
  );
}
