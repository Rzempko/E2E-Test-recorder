import { useCallback, useMemo, useReducer } from 'react';
import { createProject, type Project } from '../../../shared/project.schema';

/** Zaznaczenie w drzewie: oba null = projekt, scenarioId = scenariusz, stepId = krok. */
export interface Selection {
  scenarioId: string | null;
  stepId: string | null;
}

interface State {
  project: Project;
  /** Treść ostatnio zapisanego/otwartego projektu (porównanie = „niezapisane zmiany”). */
  savedJson: string;
  path: string | null;
  past: { project: Project; selection: Selection }[];
  future: { project: Project; selection: Selection }[];
  selection: Selection;
  /** Łączenie kolejnych zmian tego samego pola w jeden wpis historii. */
  lastKey: string | null;
  lastAt: number;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1500;
const ROOT: Selection = { scenarioId: null, stepId: null };

type Action =
  | { type: 'load'; project: Project; path: string | null; saved: boolean }
  | { type: 'edit'; fn: (p: Project) => Project; key?: string; select?: Selection }
  | { type: 'select'; selection: Selection }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'saved'; project: Project; path: string };

function validSelection(project: Project, sel: Selection): Selection {
  const scenario = sel.scenarioId ? project.scenarios.find((s) => s.id === sel.scenarioId) : undefined;
  if (!scenario) return ROOT;
  if (sel.stepId && !scenario.steps.some((s) => s.id === sel.stepId)) return { scenarioId: scenario.id, stepId: null };
  return sel;
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'load':
      return {
        project: action.project,
        savedJson: action.saved ? JSON.stringify(action.project) : '',
        path: action.path,
        past: [],
        future: [],
        selection: action.project.scenarios[0] ? { scenarioId: action.project.scenarios[0].id, stepId: null } : ROOT,
        lastKey: null,
        lastAt: 0,
      };
    case 'edit': {
      const next = action.fn(state.project);
      if (next === state.project) return action.select ? { ...state, selection: validSelection(next, action.select) } : state;
      const t = Date.now();
      const coalesce = action.key !== undefined && action.key === state.lastKey && t - state.lastAt < COALESCE_MS;
      const past = coalesce ? state.past : [...state.past, { project: state.project, selection: state.selection }].slice(-HISTORY_LIMIT);
      return {
        ...state,
        project: next,
        past,
        future: [],
        selection: validSelection(next, action.select ?? state.selection),
        lastKey: action.key ?? null,
        lastAt: t,
      };
    }
    case 'select':
      return { ...state, selection: validSelection(state.project, action.selection), lastKey: null };
    case 'undo': {
      const prev = state.past[state.past.length - 1];
      if (!prev) return state;
      return {
        ...state,
        project: prev.project,
        selection: validSelection(prev.project, prev.selection),
        past: state.past.slice(0, -1),
        future: [{ project: state.project, selection: state.selection }, ...state.future],
        lastKey: null,
      };
    }
    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      return {
        ...state,
        project: next.project,
        selection: validSelection(next.project, next.selection),
        past: [...state.past, { project: state.project, selection: state.selection }],
        future: state.future.slice(1),
        lastKey: null,
      };
    }
    case 'saved':
      // Zapis nie czyści historii (jak w IDE) – można cofnąć do stanu sprzed zapisu.
      return { ...state, project: action.project, savedJson: JSON.stringify(action.project), path: action.path, lastKey: null };
  }
}

function initial(): State {
  const project = createProject('Nowy projekt');
  return { project, savedJson: JSON.stringify(project), path: null, past: [], future: [], selection: ROOT, lastKey: null, lastAt: 0 };
}

export function useProjectStore() {
  const [state, dispatch] = useReducer(reducer, undefined, initial);

  const dirty = useMemo(() => JSON.stringify(state.project) !== state.savedJson, [state.project, state.savedJson]);

  const load = useCallback((project: Project, path: string | null, saved = true) => dispatch({ type: 'load', project, path, saved }), []);
  const edit = useCallback((fn: (p: Project) => Project, opts?: { key?: string; select?: Selection }) => dispatch({ type: 'edit', fn, ...opts }), []);
  const select = useCallback((selection: Selection) => dispatch({ type: 'select', selection }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  const markSaved = useCallback((project: Project, path: string) => dispatch({ type: 'saved', project, path }), []);

  return {
    project: state.project,
    path: state.path,
    selection: state.selection,
    dirty,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    load,
    edit,
    select,
    undo,
    redo,
    markSaved,
  };
}

export type ProjectStore = ReturnType<typeof useProjectStore>;
