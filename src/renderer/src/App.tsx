import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { copyScenario, defaultStep, moveStep, validateScenario } from '../../engine/ScenarioEngine';
import { referenceIssues, scenarioCallers, scenarioDependencies } from '../../shared/scenarioRefs';
import { newStepId } from '../../shared/ids';
import type { MenuCommand } from '../../shared/menu';
import type { ImportPreview } from '../../shared/pack';
import { createProject, type Project } from '../../shared/project.schema';
import type { RunDetail } from '../../shared/run';
import { STEP_TYPES, type Scenario, type Step, type StepType } from '../../shared/scenario.schema';
import type { PickedElement } from '../../shared/types';
import { ApiError, call, messageOf, subscribe } from './api';
import { BrowserViewport } from './components/BrowserViewport';
import { ExportDialog } from './components/ExportDialog';
import { ImportDialog } from './components/ImportDialog';
import { ProjectTree, type ScenarioRunState } from './components/ProjectTree';
import { PropertiesPanel, type ScenarioIssues } from './components/PropertiesPanel';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { TabStrip } from './components/TabStrip';
import { Toolbar } from './components/Toolbar';
import { Alert, Badge, Modal } from './components/ui';
import { VerifyPanel } from './components/VerifyPanel';
import { useOverlay, useOverlayOpen } from './hooks/overlay';
import { useBrowserStatus } from './hooks/useBrowserStatus';
import { useLookups } from './hooks/useLookups';
import { useRecorderStatus } from './hooks/useRecorderStatus';
import { useRunnerStatus } from './hooks/useRunnerStatus';
import { pl } from './i18n/pl';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  addScenario,
  findScenario,
  freshSteps,
  insertSteps,
  newScenario,
  removeScenario,
  removeSteps,
  uniqueScenarioName,
  updateScenario,
} from './state/projectOps';
import { useProjectStore } from './state/useProjectStore';

type Notice = { tone: 'info' | 'error' | 'warn'; text: string };
type Clipboard = { kind: 'steps'; steps: Step[] } | { kind: 'scenario'; scenario: Scenario };

interface RecTarget {
  scenarioId: string;
  afterStepId: string | null;
  /** Rejestrator potwierdził start – dopiero powrót do „idle” oznacza koniec tego nagrania. */
  seenActive: boolean;
}

interface VerifyContext {
  /** Asercje trafią do bieżącego nagrania (a nie do projektu). */
  intoRecording: boolean;
  resumeRecording: boolean;
  scenarioId: string | null;
  afterStepId: string | null;
}

// ---------------------------------------------------------------------------
// Dzielniki kolumn
// ---------------------------------------------------------------------------

const LAYOUT_KEY = 'tr.layout';
interface Layout {
  left: number;
  right: number;
  tree: boolean;
  props: boolean;
}
const DEFAULT_LAYOUT: Layout = { left: 300, right: 360, tree: true, props: true };

function initialLayout(): Layout {
  try {
    const stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<Layout>;
    return { ...DEFAULT_LAYOUT, ...stored };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Przeciąganie dzielnika: w tym czasie widok przeglądarki jest chowany, żeby nie przechwytywał myszy. */
function Splitter({ width, onWidth, side, min, max }: { width: number; onWidth(w: number): void; side: 'left' | 'right'; min: number; max: number }) {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ x: 0, width });
  useOverlay(dragging);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    start.current = { x: e.clientX, width };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const delta = e.clientX - start.current.x;
    onWidth(Math.min(max, Math.max(min, start.current.width + (side === 'left' ? delta : -delta))));
  };
  const stop = () => setDragging(false);

  return (
    <div
      className={`splitter${dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? 'Szerokość panelu projektu' : 'Szerokość panelu właściwości'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
    />
  );
}

function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

/** Kroki z błędami walidacji na ścieżce projektu (scenarios.N.steps.M…) → zaznaczenie w drzewku. */
function selectionFromIssuePath(project: Project, path: (string | number)[]) {
  if (path[0] !== 'scenarios' || typeof path[1] !== 'number') return null;
  const scenario = project.scenarios[path[1]];
  if (!scenario) return null;
  const step = path[2] === 'steps' && typeof path[3] === 'number' ? scenario.steps[path[3]] : undefined;
  return { scenarioId: scenario.id, stepId: step?.id ?? null };
}

// ---------------------------------------------------------------------------

export function App() {
  const store = useProjectStore();
  const { project, selection, edit, select } = store;
  /** Okno nad obszarem roboczym (raporty, ustawienia); przeglądarka pod spodem zostaje aktywna. */
  const [panel, setPanel] = useState<'reports' | 'settings' | null>(null);
  const [layout, setLayout] = useState(initialLayout);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [projectEnvId, setProjectEnvId] = useState<string | null>(null);
  const [runDetails, setRunDetails] = useState<Map<string, RunDetail>>(new Map());
  const [recTargetView, setRecTargetView] = useState<{ scenarioId: string; afterStepId: string | null } | null>(null);
  const [verify, setVerify] = useState<{ picked: PickedElement; ctx: VerifyContext } | null>(null);
  const [picking, setPicking] = useState(false);
  const [textFocus, setTextFocus] = useState(false);
  const [canPaste, setCanPaste] = useState(false);
  const [legacy, setLegacy] = useState<Scenario[]>([]);
  const [focusNameKey, setFocusNameKey] = useState(0);
  const lookups = useLookups();
  const status = useBrowserStatus();
  const [recorder, setRecorder] = useRecorderStatus();
  const runner = useRunnerStatus();
  const overlayOpen = useOverlayOpen();
  const filterRef = useRef<HTMLInputElement>(null);
  const clipboard = useRef<Clipboard | null>(null);
  const recTarget = useRef<RecTarget | null>(null);
  const playQueue = useRef<{ ids: string[]; results: { name: string; status: string }[] } | null>(null);

  // Najnowszy stan dla poleceń wywoływanych asynchronicznie (menu, kolejka odtwarzania).
  const latest = useRef({ project, selection, recorder, runner, store, projectEnvId });
  latest.current = { project, selection, recorder, runner, store, projectEnvId };

  const error = useCallback((e: unknown) => setNotice({ tone: 'error', text: messageOf(e) }), []);

  const recordedFileIds = recorder.steps.flatMap(({ step }) => step.type === 'upload' ? step.fileIds ?? [] : []).join(',');
  useEffect(() => {
    if (!recordedFileIds) return;
    void call('files:list').then(lookups.setFiles).catch(error);
  }, [recordedFileIds, lookups.setFiles, error]);

  useEffect(() => localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)), [layout]);

  // ------------------------------------------------------------ walidacja
  const issues = useMemo(() => {
    const map = new Map<string, ScenarioIssues>();
    const entryFor = (id: string) => {
      let entry = map.get(id);
      if (!entry) map.set(id, (entry = { general: [], steps: new Map() }));
      return entry;
    };
    const addStepIssue = (id: string, stepIndex: number, message: string) => {
      const entry = entryFor(id);
      entry.steps.set(stepIndex, [...(entry.steps.get(stepIndex) ?? []), message]);
    };
    for (const s of project.scenarios) {
      const result = validateScenario(s);
      if (result.ok) continue;
      for (const i of result.issues) {
        if (i.stepIndex !== null) addStepIssue(s.id, i.stepIndex, i.message);
        else entryFor(s.id).general.push(i.message);
      }
    }
    // Odwołania „Wykonaj scenariusz”: brakujący scenariusz, pętla.
    for (const r of referenceIssues(project.scenarios)) addStepIssue(project.scenarios[r.scenarioIndex]!.id, r.stepIndex, r.message);
    // Scenariusz wykonujący scenariusz z błędami też nie da się odtworzyć.
    const broken = new Set(map.keys());
    for (const s of project.scenarios) {
      const bad = scenarioDependencies([s.id], project.scenarios).scenarios.filter((d) => broken.has(d.id));
      if (bad.length) entryFor(s.id).general.push(`Wykonywany scenariusz zawiera błędy: ${bad.map((d) => `„${d.name}”`).join(', ')}.`);
    }
    return map;
  }, [project.scenarios]);

  const selectedScenario = findScenario(project, selection.scenarioId);
  const selectedStepIndex = selectedScenario && selection.stepId ? selectedScenario.steps.findIndex((s) => s.id === selection.stepId) : -1;
  const recording = recorder.state !== 'idle';
  const running = runner.state !== 'idle';

  const playBlocked = !selectedScenario
    ? 'Zaznacz scenariusz w panelu projektu.'
    : issues.has(selectedScenario.id)
      ? 'Popraw błędy w scenariuszu przed odtworzeniem.'
      : selectedScenario.steps.length === 0
        ? 'Scenariusz nie ma kroków.'
        : null;

  // ------------------------------------------------------------ projekt: start, otwieranie, zapis
  const loadOpened = useCallback(
    (opened: { project: Project; path: string | null; notes: string[] }) => {
      store.load(opened.project, opened.path);
      setRunDetails(new Map());
      if (opened.notes.length) setNotice({ tone: 'info', text: opened.notes.join(' ') });
    },
    [store.load],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [opened, old] = await Promise.all([call('project:restore'), call('project:legacyScenarios')]);
        if (!active) return;
        setLegacy(old);
        let loaded: Scenario[] = [];
        if (opened) {
          loadOpened(opened);
          loaded = opened.project.scenarios;
        } else if (old.length) {
          loaded = old;
          // Pierwsze uruchomienie po aktualizacji: scenariusze z bazy trafiają do nowego (niezapisanego) projektu.
          store.load(createProject('Scenariusze z poprzedniej wersji', old), null, false);
          setNotice({
            tone: 'info',
            text: `Scenariusze z poprzedniej wersji (${old.length}) przeniesiono do nowego projektu. Zapisz go w wybranym folderze (Plik → Zapisz projekt, Ctrl+S).`,
          });
        }
        // Plik przekazany przy uruchomieniu (dwuklik .trscenario/.trpack) – dopiero po wczytaniu projektu,
        // żeby podgląd importu widział konflikty z jego scenariuszami (stan Reacta nie jest jeszcze odświeżony).
        const pending = await call('import:takePending', { existing: loaded.map((s) => ({ id: s.id, name: s.name })) });
        if (active) showImport(pending);
      } catch (e) {
        error(e);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Środowisko przypisane lokalnie do projektu.
  useEffect(() => {
    let active = true;
    call('project:getEnvironment', { projectId: project.id })
      .then((r) => active && setProjectEnvId(r.environmentId))
      .catch(() => active && setProjectEnvId(null));
    return () => {
      active = false;
    };
  }, [project.id, lookups.environments]);

  const changeEnvironment = (environmentId: string | null) =>
    void call('project:setEnvironment', { projectId: project.id, environmentId })
      .then((r) => setProjectEnvId(r.environmentId))
      .catch(error);

  const confirmDiscard = (): boolean => !latest.current.store.dirty || window.confirm('Projekt ma niezapisane zmiany. Porzucić je?');

  const assertIdle = (): boolean => {
    if (latest.current.recorder.state !== 'idle' || latest.current.runner.state !== 'idle') {
      setNotice({ tone: 'warn', text: 'Zatrzymaj nagrywanie lub odtwarzanie, zanim zmienisz projekt.' });
      return false;
    }
    return true;
  };

  const openProject = async (path?: string) => {
    if (!assertIdle() || !confirmDiscard()) return;
    try {
      const opened = await call('project:open', path ? { path } : {});
      if (opened) loadOpened(opened);
    } catch (e) {
      error(e);
    }
  };

  const newProject = () => {
    if (!assertIdle() || !confirmDiscard()) return;
    store.load(createProject('Nowy projekt'), null);
    setRunDetails(new Map());
    setNotice({ tone: 'info', text: 'Utworzono nowy projekt. Zapisz go (Ctrl+S), aby wybrać folder i nazwę pliku.' });
  };

  const save = async (saveAs = false): Promise<boolean> => {
    const { project: current, store: s } = latest.current;
    try {
      const result = await call('project:save', { project: current, path: s.path, saveAs });
      if (!result) return false;
      s.markSaved(result.project, result.path);
      setNotice({ tone: 'info', text: `Zapisano projekt: ${result.path}` });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.issues?.length) {
        const sel = selectionFromIssuePath(current, e.issues[0]!.path);
        if (sel) select(sel);
      }
      error(e);
      return false;
    }
  };

  // ------------------------------------------------------------ pliki z systemu
  const showImport = useCallback((preview: ImportPreview | null) => {
    if (!preview) return;
    void lookups.refresh();
    setImportPreview(preview);
    setPanel(null);
  }, [lookups.refresh]);

  const existing = () => latest.current.project.scenarios.map((s) => ({ id: s.id, name: s.name }));

  useEffect(() => {
    const offImport = subscribe('import:opened', () => {
      void call('import:takePending', { existing: existing() }).then(showImport).catch(error);
    });
    const offProject = subscribe('project:openRequested', ({ path }) => void openProject(path));
    return () => {
      offImport();
      offProject();
    };
  }, []);

  // ------------------------------------------------------------ odtwarzanie
  useEffect(() => {
    const run = runner.run;
    if (run?.scenarioId) setRunDetails((prev) => new Map(prev).set(run.scenarioId!, run));
  }, [runner.run]);

  const runStates = useMemo(() => {
    const map = new Map<string, ScenarioRunState>();
    for (const [id, run] of runDetails) {
      const live = runner.run?.id === run.id && runner.state !== 'idle';
      map.set(id, {
        status: run.status,
        steps: new Map(run.steps.map((s) => [s.stepId, s.status])),
        currentStepId: live && runner.currentIndex !== null ? (run.steps[runner.currentIndex]?.stepId ?? null) : null,
      });
    }
    return map;
  }, [runDetails, runner.state, runner.currentIndex, runner.run?.id]);

  const startRun = async (scenarioId: string, range?: { from: number; to: number }) => {
    const { project: current } = latest.current;
    const scenario = findScenario(current, scenarioId);
    if (!scenario) return;
    setPanel(null);
    try {
      const library = scenarioDependencies([scenario.id], current.scenarios).scenarios;
      await call('runner:start', { scenario, library, projectId: current.id, ...(range ? { range } : {}) });
    } catch (e) {
      playQueue.current = null;
      error(e);
    }
  };

  // Kolejka „Odtwórz wszystkie”: następny scenariusz po zakończeniu poprzedniego.
  const lastRunnerState = useRef(runner.state);
  useEffect(() => {
    const finished = lastRunnerState.current !== 'idle' && runner.state === 'idle';
    lastRunnerState.current = runner.state;
    const queue = playQueue.current;
    if (!finished || !queue) return;
    if (runner.run) queue.results.push({ name: runner.run.scenarioName, status: runner.run.status });
    if (runner.run?.status === 'aborted') queue.ids = [];
    const next = queue.ids.shift();
    if (next) {
      void startRun(next);
      return;
    }
    playQueue.current = null;
    const passed = queue.results.filter((r) => r.status === 'passed').length;
    const failed = queue.results.filter((r) => r.status !== 'passed');
    setNotice({
      tone: failed.length ? 'error' : 'info',
      text: `Odtworzono ${queue.results.length} scenariuszy: ${passed} zaliczonych${failed.length ? `, niezaliczone: ${failed.map((f) => f.name).join(', ')}` : ''}.`,
    });
  }, [runner.state]);

  const playAll = () => {
    const { project: current } = latest.current;
    const ids = current.scenarios.filter((s) => !issues.has(s.id) && s.steps.length > 0).map((s) => s.id);
    const skipped = current.scenarios.length - ids.length;
    if (ids.length === 0) {
      setNotice({ tone: 'warn', text: 'Brak scenariuszy do odtworzenia (puste lub z błędami).' });
      return;
    }
    if (skipped) setNotice({ tone: 'warn', text: `Pominięto scenariusze puste lub z błędami: ${skipped}.` });
    playQueue.current = { ids: ids.slice(1), results: [] };
    void startRun(ids[0]!);
  };

  // ------------------------------------------------------------ nagrywanie do zaznaczonego miejsca
  const startRecording = async () => {
    if (latest.current.runner.state !== 'idle') return;
    setPanel(null);
    let { scenarioId, stepId } = latest.current.selection;
    if (!scenarioId || !findScenario(latest.current.project, scenarioId)) {
      const scenario = newScenario(latest.current.project, 'Nowe nagranie');
      edit((p) => addScenario(p, scenario), { select: { scenarioId: scenario.id, stepId: null } });
      scenarioId = scenario.id;
      stepId = null;
    }
    try {
      const status = await call('recorder:start');
      recTarget.current = { scenarioId, afterStepId: stepId, seenActive: false };
      setRecTargetView({ scenarioId, afterStepId: stepId });
      setRecorder(status);
    } catch (e) {
      error(e);
    }
  };

  // Koniec nagrania → kroki trafiają do scenariusza (jedna zmiana do cofnięcia).
  useEffect(() => {
    const target = recTarget.current;
    if (!target) return;
    if (recorder.state !== 'idle') {
      target.seenActive = true;
      return;
    }
    if (!target.seenActive) return;
    recTarget.current = null;
    setRecTargetView(null);
    let steps = recorder.steps.map((r) => r.step);
    const current = latest.current.project;
    const scenario = findScenario(current, target.scenarioId);
    // Dopisywanie do istniejących kroków: początkowe „Przejdź do” (adres w chwili startu) jest zbędne.
    if (scenario && scenario.steps.length > 0 && steps[0]?.type === 'navigate') steps = steps.slice(1);
    if (steps.length === 0) return;
    const baseUrl = recorder.baseUrl;
    if (!scenario) {
      const created = newScenario(current, 'Nowe nagranie', steps, baseUrl);
      edit((p) => addScenario(p, created), { select: { scenarioId: created.id, stepId: null } });
    } else {
      edit(
        (p) => {
          const after = target.afterStepId && scenario.steps.some((s) => s.id === target.afterStepId) ? target.afterStepId : null;
          const { project: next } = insertSteps(p, scenario.id, after, steps);
          return baseUrl && !scenario.baseUrl ? updateScenario(next, scenario.id, (s) => ({ ...s, baseUrl })) : next;
        },
        { select: { scenarioId: scenario.id, stepId: null } },
      );
    }
    setNotice({ tone: 'info', text: `Dodano nagrane kroki: ${steps.length}. Cofnij: Ctrl+Z.` });
    // Projekt bez środowiska: przypisujemy środowisko o adresie bazowym nagrania.
    const base = baseUrl?.replace(/\/+$/, '');
    if (!latest.current.projectEnvId && base) {
      const match = lookups.environments.find((e) => e.baseUrl === base);
      if (match) changeEnvironment(match.id);
    }
  }, [recorder]);

  const recorderCall = (channel: 'recorder:pause' | 'recorder:resume' | 'recorder:stop') => void call(channel).then(setRecorder).catch(error);

  // ------------------------------------------------------------ narzędzia: weryfikacja i oczekiwanie
  const pick = async (ctx: VerifyContext) => {
    setPicking(true);
    try {
      const picked = await call('picker:pick');
      setVerify({ picked, ctx });
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'PICKER_CANCELLED')) error(e);
      if (ctx.resumeRecording) recorderCall('recorder:resume');
    } finally {
      setPicking(false);
    }
  };

  const startVerify = async () => {
    const { recorder: rec, selection: sel, runner: run } = latest.current;
    if (run.state !== 'idle' || picking) return;
    setPanel(null);
    if (rec.state === 'idle' && !sel.scenarioId) {
      setNotice({ tone: 'warn', text: 'Zaznacz scenariusz (lub krok), po którym ma się znaleźć weryfikacja.' });
      return;
    }
    let resumeRecording = false;
    if (rec.state === 'recording') {
      try {
        setRecorder(await call('recorder:pause'));
        resumeRecording = true;
      } catch (e) {
        error(e);
        return;
      }
    }
    setVerify(null);
    await pick({ intoRecording: rec.state !== 'idle', resumeRecording, scenarioId: sel.scenarioId, afterStepId: sel.stepId });
  };

  const confirmVerify = async (steps: Step[]) => {
    const current = verify;
    setVerify(null);
    if (!current) return;
    const { ctx } = current;
    if (ctx.intoRecording) {
      try {
        setRecorder(await call('recorder:addSteps', { steps }));
        if (ctx.resumeRecording) setRecorder(await call('recorder:resume'));
      } catch (e) {
        error(e);
      }
      return;
    }
    if (!ctx.scenarioId) return;
    const scenarioId = ctx.scenarioId;
    const fresh = freshSteps(steps);
    edit((p) => insertSteps(p, scenarioId, ctx.afterStepId, fresh).project, { select: { scenarioId, stepId: fresh[fresh.length - 1]!.id } });
  };

  const cancelVerify = () => {
    const current = verify;
    setVerify(null);
    if (current?.ctx.resumeRecording) recorderCall('recorder:resume');
  };

  const insertIntoSelection = (steps: Step[]) => {
    const { selection: sel } = latest.current;
    if (!sel.scenarioId) {
      setNotice({ tone: 'warn', text: 'Zaznacz scenariusz (lub krok), do którego dodać krok.' });
      return;
    }
    // Identyfikatory nadajemy przed zmianą – reduktor wykonuje ją później (zaznaczenie idzie razem z nią).
    const scenarioId = sel.scenarioId;
    const fresh = freshSteps(steps);
    edit((p) => insertSteps(p, scenarioId, sel.stepId, fresh).project, { select: { scenarioId, stepId: fresh[fresh.length - 1]!.id } });
  };

  const addWait = () => {
    const step: Step = { id: newStepId(), type: 'wait', durationMs: 1000 };
    if (latest.current.recorder.state !== 'idle') {
      void call('recorder:addSteps', { steps: [step] }).then(setRecorder).catch(error);
      return;
    }
    insertIntoSelection([step]);
  };

  // ------------------------------------------------------------ edycja (schowek, usuwanie, kolejność)
  const selectedStep = (): { scenario: Scenario; step: Step; index: number } | null => {
    const { project: p, selection: sel } = latest.current;
    const scenario = findScenario(p, sel.scenarioId);
    const index = scenario && sel.stepId ? scenario.steps.findIndex((s) => s.id === sel.stepId) : -1;
    return scenario && index >= 0 ? { scenario, step: scenario.steps[index]!, index } : null;
  };

  const copy = () => {
    const { project: p, selection: sel } = latest.current;
    const st = selectedStep();
    const scenario = findScenario(p, sel.scenarioId);
    if (st) clipboard.current = { kind: 'steps', steps: [structuredClone(st.step)] };
    else if (scenario) clipboard.current = { kind: 'scenario', scenario: structuredClone(scenario) };
    else return false;
    setCanPaste(true);
    return true;
  };

  const remove = () => {
    const { project: p, selection: sel } = latest.current;
    const st = selectedStep();
    if (st) {
      const next = st.scenario.steps[st.index + 1] ?? st.scenario.steps[st.index - 1];
      edit((x) => removeSteps(x, st.scenario.id, [st.step.id]), { select: { scenarioId: st.scenario.id, stepId: next?.id ?? null } });
      return;
    }
    const scenario = findScenario(p, sel.scenarioId);
    if (scenario) {
      const callers = scenarioCallers(scenario.id, p.scenarios);
      if (
        callers.length > 0 &&
        !window.confirm(
          `Scenariusz „${scenario.name}” jest wykonywany w: ${callers.map((c) => `„${c.name}”`).join(', ')}. Po usunięciu te kroki trzeba będzie poprawić. Usunąć?`,
        )
      ) {
        return;
      }
      edit((x) => removeScenario(x, scenario.id), { select: { scenarioId: null, stepId: null } });
      setNotice({ tone: 'info', text: `Usunięto scenariusz „${scenario.name}”. Cofnij: Ctrl+Z.` });
    }
  };

  const paste = () => {
    const clip = clipboard.current;
    if (!clip) return;
    const { project: p, selection: sel } = latest.current;
    if (clip.kind === 'steps') {
      insertIntoSelection(clip.steps);
      return;
    }
    const copyOf = copyScenario(clip.scenario, uniqueScenarioName(p, clip.scenario.name));
    const index = sel.scenarioId ? p.scenarios.findIndex((s) => s.id === sel.scenarioId) + 1 : p.scenarios.length;
    edit((x) => addScenario(x, copyOf, index), { select: { scenarioId: copyOf.id, stepId: null } });
  };

  const duplicate = () => {
    const { selection: sel } = latest.current;
    const st = selectedStep();
    if (st) {
      const [copyOf] = freshSteps([st.step]);
      edit((x) => insertSteps(x, st.scenario.id, st.step.id, [copyOf!]).project, { select: { scenarioId: st.scenario.id, stepId: copyOf!.id } });
      return;
    }
    const { project: p } = latest.current;
    const source = findScenario(p, sel.scenarioId);
    if (source) {
      const copyOf = copyScenario(source, uniqueScenarioName(p, `${source.name} (kopia)`));
      const index = p.scenarios.findIndex((s) => s.id === source.id) + 1;
      edit((x) => addScenario(x, copyOf, index), { select: { scenarioId: copyOf.id, stepId: null } });
    }
  };

  const moveSelected = (delta: number) => {
    const st = selectedStep();
    if (!st) return;
    const to = st.index + delta;
    if (to < 0 || to >= st.scenario.steps.length) return;
    edit((x) => updateScenario(x, st.scenario.id, (s) => moveStep(s, st.step.id, to)));
  };

  const toggleSelected = () => {
    const st = selectedStep();
    if (!st) return;
    const { disabled: _d, ...rest } = st.step;
    const next = (st.step.disabled ? rest : { ...st.step, disabled: true }) as Step;
    edit((x) => updateScenario(x, st.scenario.id, (s) => ({ ...s, steps: s.steps.map((y) => (y.id === st.step.id ? next : y)) })));
  };

  const addNewScenario = () => {
    const scenario = newScenario(latest.current.project);
    const sel = latest.current.selection;
    const index = sel.scenarioId ? latest.current.project.scenarios.findIndex((s) => s.id === sel.scenarioId) + 1 : undefined;
    edit((p) => addScenario(p, scenario, index), { select: { scenarioId: scenario.id, stepId: null } });
    setPanel(null);
    setFocusNameKey((k) => k + 1);
  };

  const addLegacy = () => {
    const ids = new Set(project.scenarios.map((s) => s.id));
    const toAdd = legacy.filter((s) => !ids.has(s.id));
    if (toAdd.length === 0) return;
    edit((p) => toAdd.reduce((acc, s) => addScenario(acc, s), p));
    setNotice({ tone: 'info', text: `Dodano do projektu ${toAdd.length} scenariuszy z poprzedniej wersji.` });
  };

  // ------------------------------------------------------------ polecenia (menu, przyciski, menu kontekstowe)
  const runCommand = (command: MenuCommand, arg?: string) => {
    const st = selectedStep();
    const sel = latest.current.selection;
    switch (command) {
      case 'file.newProject':
        return newProject();
      case 'file.open':
        return void openProject();
      case 'file.openRecent':
        return void openProject(arg);
      case 'file.save':
        return void save(false);
      case 'file.saveAs':
        return void save(true);
      case 'file.saveAndClose':
        return void save(false).then((ok) => {
          if (ok) void call('app:closeWindow');
        });
      case 'file.newScenario':
        return addNewScenario();
      case 'file.import':
        if (!assertIdle()) return;
        return void call('import:choose', { existing: existing() }).then(showImport).catch(error);
      case 'file.export': {
        const list = latest.current.project.scenarios;
        if (list.length === 0) return;
        return setExporting(sel.scenarioId ? [sel.scenarioId] : list.map((s) => s.id));
      }
      case 'edit.undo':
        return store.undo();
      case 'edit.redo':
        return store.redo();
      case 'edit.copy':
        return void copy();
      case 'edit.cut':
        if (copy()) remove();
        return;
      case 'edit.paste':
        return paste();
      case 'edit.duplicate':
        return duplicate();
      case 'edit.delete':
        return remove();
      case 'edit.find':
        setPanel(null);
        setLayout((l) => ({ ...l, tree: true }));
        return void setTimeout(() => filterRef.current?.focus());
      case 'insert.verify':
        return void startVerify();
      case 'insert.wait':
        return addWait();
      case 'insert.step':
        if (arg && (STEP_TYPES as string[]).includes(arg)) insertIntoSelection([defaultStep(arg as StepType)]);
        return;
      case 'insert.pick':
        return;
      case 'step.moveUp':
        return moveSelected(-1);
      case 'step.moveDown':
        return moveSelected(1);
      case 'step.toggle':
        return toggleSelected();
      case 'run.record':
        return void startRecording();
      case 'run.pause':
        return recorderCall(latest.current.recorder.state === 'recording' ? 'recorder:pause' : 'recorder:resume');
      case 'run.stopRecording':
        return recorderCall('recorder:stop');
      case 'run.play':
        if (sel.scenarioId) void startRun(sel.scenarioId);
        return;
      case 'run.playFrom':
        if (st) void startRun(st.scenario.id, { from: st.index, to: st.scenario.steps.length - 1 });
        return;
      case 'run.playTo':
        if (st) void startRun(st.scenario.id, { from: 0, to: st.index });
        return;
      case 'run.playStep':
        if (st) void startRun(st.scenario.id, { from: st.index, to: st.index });
        return;
      case 'run.playAll':
        return playAll();
      case 'run.stop':
        playQueue.current = null;
        return void call('runner:stop').catch(error);
      case 'tools.reports':
        return setPanel('reports');
      case 'tools.settings':
        return setPanel('settings');
      case 'view.toggleTree':
        return setLayout((l) => ({ ...l, tree: !l.tree }));
      case 'view.toggleProps':
        return setLayout((l) => ({ ...l, props: !l.props }));
      case 'help.shortcuts':
        return setShortcuts(true);
    }
  };

  const commandRef = useRef(runCommand);
  commandRef.current = runCommand;
  const onCommand = useCallback((command: MenuCommand, arg?: string) => commandRef.current(command, arg), []);

  useEffect(() => subscribe('menu:command', (e) => commandRef.current(e.command, e.arg)), []);

  // ------------------------------------------------------------ stan menu (włączone pozycje, tytuł okna)
  useEffect(() => {
    const update = () => setTextFocus(isTextField(document.activeElement));
    const onOut = () => setTimeout(update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', onOut);
    };
  }, []);

  useEffect(() => {
    void call('app:menuState', {
      dirty: store.dirty,
      canUndo: store.canUndo,
      canRedo: store.canRedo,
      hasScenario: !!selectedScenario,
      hasStep: selectedStepIndex >= 0,
      canPaste,
      recorder: recorder.state,
      running,
      textFocus,
      projectName: project.name.slice(0, 200),
      projectPath: store.path,
    }).catch(() => undefined);
  }, [store.dirty, store.canUndo, store.canRedo, !!selectedScenario, selectedStepIndex >= 0, canPaste, recorder.state, running, textFocus, project.name, store.path]);

  // Po zamknięciu ustawień – świeża lista środowisk i sekretów.
  useEffect(() => {
    if (panel === null) void lookups.refresh();
  }, [panel]);

  const openReport = (runId: string) => {
    setSelectedRun(runId);
    setPanel('reports');
  };

  const verifyDestination = verify?.ctx.intoRecording
    ? 'do bieżącego nagrania'
    : verify?.ctx.afterStepId
      ? `po kroku ${(findScenario(project, verify.ctx.scenarioId)?.steps.findIndex((s) => s.id === verify.ctx.afterStepId) ?? 0) + 1}`
      : 'na koniec scenariusza';

  const envName = lookups.environments.find((e) => e.id === projectEnvId)?.name;
  const recordingTarget = recTargetView ? { ...recTargetView, steps: recorder.steps } : null;

  return (
    <div className="app">
      <Toolbar
        status={status}
        recorder={recorder}
        runner={runner}
        playBlocked={playBlocked}
        hasStep={selectedStepIndex >= 0}
        canInsert={!!selectedScenario || recording}
        picking={picking}
        environments={lookups.environments}
        environmentId={projectEnvId}
        onEnvironment={changeEnvironment}
        onCommand={onCommand}
        onError={(text) => setNotice(text ? { tone: 'error', text } : null)}
      />
      {notice ? (
        <div className="notice-bar">
          <Alert tone={notice.tone} onClose={() => setNotice(null)}>
            {notice.text}
          </Alert>
        </div>
      ) : null}

      <div className="workspace">
        {layout.tree ? (
          <>
            <aside className="side side-left" style={{ width: layout.left }}>
              <ProjectTree store={store} issues={issues} runs={runStates} recording={recordingTarget} filterRef={filterRef} onCommand={onCommand} />
            </aside>
            <Splitter side="left" width={layout.left} min={220} max={560} onWidth={(left) => setLayout((l) => ({ ...l, left }))} />
          </>
        ) : null}
        <section className="browser-area">
          <TabStrip status={status} onError={(text) => setNotice({ tone: 'error', text })} />
          <BrowserViewport visible={!overlayOpen} />
        </section>
        {layout.props ? (
          <>
            <Splitter side="right" width={layout.right} min={280} max={620} onWidth={(right) => setLayout((l) => ({ ...l, right }))} />
            <aside className="side side-right" style={{ width: layout.right }}>
              {picking ? (
                <div className="props-panel">
                  <div className="panel-title">
                    <span>🔍 Weryfikacja</span>
                  </div>
                  <div className="props-body">
                    <div className="props-section">
                      <p className="inline-msg inline-info">Kliknij w przeglądarce element, który chcesz sprawdzić (Esc – anuluj).</p>
                      <button type="button" className="btn" onClick={() => void call('picker:cancel')}>
                        Anuluj wskazywanie
                      </button>
                    </div>
                  </div>
                </div>
              ) : verify ? (
                <div className="props-panel">
                  <div className="panel-title">
                    <span>Właściwości</span>
                  </div>
                  <div className="props-body">
                    <VerifyPanel
                      key={JSON.stringify(verify.picked.target)}
                      picked={verify.picked}
                      pageUrl={status.activeUrl}
                      destination={verifyDestination}
                      onConfirm={(steps) => void confirmVerify(steps)}
                      onCancel={cancelVerify}
                      onRepick={() => {
                        const ctx = verify.ctx;
                        setVerify(null);
                        void pick({ ...ctx, resumeRecording: ctx.resumeRecording });
                      }}
                    />
                  </div>
                </div>
              ) : (
                <PropertiesPanel
                  store={store}
                  issues={issues}
                  secrets={lookups.secrets.map((s) => s.name)}
                  files={lookups.files}
                  environments={lookups.environments}
                  projectEnvId={projectEnvId}
                  onProjectEnv={changeEnvironment}
                  runDetails={runDetails}
                  running={running || recording}
                  legacyCount={legacy.filter((s) => !project.scenarios.some((p) => p.id === s.id)).length}
                  onAddLegacy={addLegacy}
                  onCommand={onCommand}
                  onOpenReport={openReport}
                  focusNameKey={focusNameKey}
                />
              )}
            </aside>
          </>
        ) : null}
      </div>

      {panel === 'reports' ? (
        <Modal title="Raporty z uruchomień" full onClose={() => setPanel(null)}>
          <div className="fullpage fullpage-split">
          <ReportsPage
            selectedId={selectedRun}
            onSelect={setSelectedRun}
            onOpenScenario={(id) => {
              if (findScenario(project, id)) {
                select({ scenarioId: id, stepId: null });
                setPanel(null);
              } else {
                setNotice({ tone: 'warn', text: 'Tego scenariusza nie ma w otwartym projekcie.' });
              }
            }}
          />
          </div>
        </Modal>
      ) : null}
      {panel === 'settings' ? (
        <Modal title="Ustawienia" full onClose={() => setPanel(null)}>
          <div className="fullpage">
            <SettingsPage onFilesChange={lookups.setFiles} />
          </div>
        </Modal>
      ) : null}

      {importPreview ? (
        <ImportDialog
          preview={importPreview}
          secrets={lookups.secrets.map((x) => x.name)}
          hasEnvironment={projectEnvId !== null}
          onClose={() => setImportPreview(null)}
          onImported={(result, scenarios) => {
            setImportPreview(null);
            edit((p) =>
              scenarios.reduce(
                (acc, s) => (acc.scenarios.some((x) => x.id === s.id) ? { ...acc, scenarios: acc.scenarios.map((x) => (x.id === s.id ? s : x)) } : addScenario(acc, s)),
                p,
              ),
            );
            if (scenarios[0]) select({ scenarioId: scenarios[0].id, stepId: null });
            const n = result.imported.length;
            setNotice({ tone: 'info', text: `Zaimportowano do projektu: ${n}${result.skipped ? `, pominięto: ${result.skipped}` : ''}. Zapisz projekt, aby zachować zmiany.` });
          }}
        />
      ) : null}
      {exporting ? <ExportDialog scenarios={project.scenarios} initial={exporting} onClose={() => setExporting(null)} /> : null}
      {shortcuts ? <ShortcutsDialog onClose={() => setShortcuts(false)} /> : null}

      <footer className="statusbar">
        <button
          type="button"
          className="panel-toggle"
          aria-pressed={layout.tree}
          aria-label={layout.tree ? 'Schowaj panel projektu' : 'Pokaż panel projektu'}
          title={`${layout.tree ? 'Schowaj' : 'Pokaż'} panel projektu (Ctrl+Shift+1)`}
          onClick={() => setLayout((l) => ({ ...l, tree: !l.tree }))}
        >
          {layout.tree ? '⇤' : '⇥'}
        </button>
        <Badge tone={status.state === 'running' ? 'ok' : status.state === 'error' ? 'error' : 'neutral'}>{pl.browser.states[status.state]}</Badge>
        {recorder.state !== 'idle' ? <Badge tone={recorder.state === 'recording' ? 'error' : 'warn'}>{pl.recorder.states[recorder.state]}</Badge> : null}
        {running ? (
          <Badge tone="busy">
            Odtwarzanie{runner.run ? `: ${runner.run.scenarioName}` : ''}
            {runner.currentIndex !== null && runner.run ? ` · krok ${runner.currentIndex + 1}/${runner.run.stepCount}` : ''}
          </Badge>
        ) : null}
        <span className="statusbar-project" title={store.path ?? 'Projekt niezapisany'}>
          {store.dirty ? '● ' : ''}
          {project.name}
          {envName ? ` · ${envName}` : ''}
        </span>
        <span className="mono statusbar-url">{status.activeUrl && status.activeUrl !== 'about:blank' ? status.activeUrl : ''}</span>
        {status.error ? <span className="statusbar-error">{status.error}</span> : null}
        <span className="statusbar-spacer" />
        <button
          type="button"
          className="panel-toggle"
          aria-pressed={layout.props}
          aria-label={layout.props ? 'Schowaj panel właściwości' : 'Pokaż panel właściwości'}
          title={`${layout.props ? 'Schowaj' : 'Pokaż'} panel właściwości (Ctrl+Shift+2)`}
          onClick={() => setLayout((l) => ({ ...l, props: !l.props }))}
        >
          {layout.props ? '⇥' : '⇤'}
        </button>
      </footer>
    </div>
  );
}
