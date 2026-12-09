import type { Locator, Step, Target, TextValue } from './scenario.schema';

/** Czytelne (po polsku) opisy kroków i elementów – dla edytora i raportów. */

const ROLE_LABELS: Record<string, string> = {
  button: 'przycisk',
  link: 'link',
  textbox: 'pole tekstowe',
  searchbox: 'pole wyszukiwania',
  checkbox: 'pole wyboru',
  radio: 'opcję',
  combobox: 'listę rozwijaną',
  listbox: 'listę',
  option: 'opcję',
  heading: 'nagłówek',
  cell: 'komórkę',
  gridcell: 'komórkę',
  columnheader: 'nagłówek kolumny',
  rowheader: 'nagłówek wiersza',
  row: 'wiersz',
  tab: 'zakładkę',
  menuitem: 'pozycję menu',
  menuitemcheckbox: 'pozycję menu',
  menuitemradio: 'pozycję menu',
  switch: 'przełącznik',
  slider: 'suwak',
  spinbutton: 'pole liczbowe',
  treeitem: 'element drzewa',
  img: 'obrazek',
  dialog: 'okno dialogowe',
  alert: 'komunikat',
  alertdialog: 'okno komunikatu',
};

const q = (s: string) => `„${s.length > 60 ? `${s.slice(0, 57)}…` : s}”`;

export function describeLocatorShort(locator: Locator): string {
  switch (locator.strategy) {
    case 'role': {
      const label = ROLE_LABELS[locator.role] ?? `element (${locator.role})`;
      return locator.name ? `${label} ${q(locator.name)}` : label;
    }
    case 'label':
      return `pole ${q(locator.value)}`;
    case 'placeholder':
      return `pole ${q(locator.value)}`;
    case 'text':
      return `element z tekstem ${q(locator.value)}`;
    case 'testId':
      return `element [data-testid=${locator.value}]`;
    case 'attribute':
      return `element [${locator.name}=${locator.value}]`;
    case 'css':
      return `element (CSS ${locator.value})`;
    case 'xpath':
      return `element (XPath ${locator.value})`;
  }
}

export function describeTarget(target: Target): string {
  const base = describeLocatorShort(target);
  const nth = target.nth !== undefined ? ` (nr ${target.nth + 1})` : '';
  const frame = target.frame?.length ? ' w ramce' : '';
  return `${base}${nth}${frame}`;
}

export function describeValue(value: TextValue): string {
  return typeof value === 'string' ? q(value) : `sekret ${value.secret}`;
}

const MATCH: Record<'exact' | 'contains' | 'regex', string> = {
  exact: 'równy',
  contains: 'zawierający',
  regex: 'pasujący do wzorca',
};

/** 1500 → „1,5 s”, 250 → „250 ms”. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : s.toLocaleString('pl-PL', { maximumFractionDigits: 2 })} s`;
}

/** Nazwa scenariusza po identyfikatorze (opis kroku „Wykonaj scenariusz”). */
export type ScenarioNameOf = (scenarioId: string) => string | undefined;

export function describeStep(step: Step, scenarioName?: ScenarioNameOf): string {
  switch (step.type) {
    case 'navigate':
      return `Przejdź do ${step.url}`;
    case 'click': {
      const verb = step.clickCount === 2 ? 'Kliknij dwukrotnie' : step.button === 'right' ? 'Kliknij prawym przyciskiem' : 'Kliknij';
      const mods = step.modifiers?.length ? ` z ${step.modifiers.join('+')}` : '';
      const opens = step.opensPage ? ` (otwiera kartę ${step.opensPage})` : '';
      return `${verb} ${describeTarget(step.target)}${mods}${opens}`;
    }
    case 'fill':
      return typeof step.value === 'string' && step.value === ''
        ? `Wyczyść ${describeTarget(step.target)}`
        : `Wpisz ${describeValue(step.value)} w ${describeTarget(step.target)}`;
    case 'press':
      return step.target ? `Naciśnij ${step.key} w ${describeTarget(step.target)}` : `Naciśnij ${step.key}`;
    case 'select':
      return `Wybierz ${step.options.map((o) => q(o.label ?? o.value)).join(', ') || '(nic)'} w ${describeTarget(step.target)}`;
    case 'check':
      return `Zaznacz ${describeTarget(step.target)}`;
    case 'uncheck':
      return `Odznacz ${describeTarget(step.target)}`;
    case 'upload':
      return step.fileIds?.length
        ? `Załącz ${step.fileIds.length === 1 ? 'plik' : `${step.fileIds.length} pliki`} w ${describeTarget(step.target)}`
        : step.files.length
          ? `Załącz ${step.files.join(', ')} w ${describeTarget(step.target)}`
          : `Usuń pliki z ${describeTarget(step.target)}`;
    case 'hover':
      return `Najedź na ${describeTarget(step.target)}`;
    case 'waitFor': {
      const state = { visible: 'widoczny', hidden: 'ukryty', attached: 'obecny', detached: 'usunięty' }[step.state];
      return `Poczekaj, aż ${describeTarget(step.target)} będzie ${state}`;
    }
    case 'closePage':
      return 'Zamknij kartę';
    case 'runScenario':
      if (!step.scenarioId) return 'Wykonaj scenariusz (nie wybrano)';
      return `Wykonaj scenariusz ${q(scenarioName?.(step.scenarioId) ?? step.scenarioId)}`;
    case 'wait':
      return `Czekaj ${formatDuration(step.durationMs)}`;
    case 'waitForLoad':
      return `Poczekaj na ${{ load: 'pełne załadowanie strony', domcontentloaded: 'wczytanie dokumentu', networkidle: 'koniec ruchu sieciowego' }[step.state]}`;
    case 'waitForUrl':
      return `Poczekaj, aż adres strony będzie ${MATCH[step.match]} ${q(step.expected)}`;
    case 'assertVisible':
      return `Sprawdź, że ${describeTarget(step.target)} jest widoczny`;
    case 'assertHidden':
      return `Sprawdź, że ${describeTarget(step.target)} jest niewidoczny`;
    case 'assertEnabled':
      return `Sprawdź, że ${describeTarget(step.target)} jest aktywny`;
    case 'assertDisabled':
      return `Sprawdź, że ${describeTarget(step.target)} jest nieaktywny`;
    case 'assertChecked':
      return `Sprawdź, że ${describeTarget(step.target)} ${step.checked ? 'jest zaznaczony' : 'nie jest zaznaczony'}`;
    case 'assertText':
      return `Sprawdź, że ${describeTarget(step.target)} ma tekst ${MATCH[step.match]} ${q(step.expected)}`;
    case 'assertValue':
      return `Sprawdź, że ${describeTarget(step.target)} ma wartość ${MATCH[step.match]} ${describeValue(step.expected)}`;
    case 'assertUrl':
      return `Sprawdź, że adres strony jest ${MATCH[step.match]} ${q(step.expected)}`;
    case 'assertCount': {
      const op = { eq: '', gte: 'co najmniej ', lte: 'co najwyżej ' }[step.operator ?? 'eq'];
      return `Sprawdź, że liczba elementów ${describeTarget(step.target)} wynosi ${op}${step.expected}`;
    }
  }
}

export const STEP_TYPE_LABELS: Record<Step['type'], string> = {
  navigate: 'Przejdź do adresu',
  click: 'Kliknij',
  fill: 'Wpisz tekst',
  press: 'Naciśnij klawisz',
  select: 'Wybierz z listy',
  check: 'Zaznacz',
  uncheck: 'Odznacz',
  upload: 'Załącz plik',
  hover: 'Najedź kursorem',
  waitFor: 'Poczekaj na element',
  closePage: 'Zamknij kartę',
  runScenario: 'Wykonaj scenariusz',
  wait: 'Czekaj (stały czas)',
  waitForLoad: 'Poczekaj na załadowanie strony',
  waitForUrl: 'Poczekaj na adres strony',
  assertVisible: 'Sprawdź: widoczny',
  assertHidden: 'Sprawdź: niewidoczny',
  assertEnabled: 'Sprawdź: aktywny',
  assertDisabled: 'Sprawdź: nieaktywny',
  assertChecked: 'Sprawdź: zaznaczenie',
  assertText: 'Sprawdź: tekst',
  assertValue: 'Sprawdź: wartość pola',
  assertUrl: 'Sprawdź: adres strony',
  assertCount: 'Sprawdź: liczba elementów',
};
