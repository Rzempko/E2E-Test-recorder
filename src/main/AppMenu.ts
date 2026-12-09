import { Menu, webContents, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import type { MenuCommand, MenuState } from '../shared/menu';
import type { RecentProject } from '../shared/project.schema';
import { STEP_TYPE_LABELS } from '../shared/describe';
import { ASSERTION_TYPES, STEP_TYPES, WAIT_TYPES } from '../shared/scenario.schema';

/**
 * Natywne menu okna (Plik, Edycja, Wstaw, Uruchom, Widok, Pomoc).
 * Natywne menu jest rysowane nad przeglądarką osadzoną – menu HTML byłoby
 * przez nią przykryte. Stan (włączone/wyłączone pozycje) przysyła panel.
 */

export interface AppMenuDeps {
  window(): BrowserWindow | null;
  send(command: MenuCommand, arg?: string): void;
  recent(): RecentProject[];
  isPackaged: boolean;
}

export const INITIAL_MENU_STATE: MenuState = {
  dirty: false,
  canUndo: false,
  canRedo: false,
  hasScenario: false,
  hasStep: false,
  canPaste: false,
  recorder: 'idle',
  running: false,
  textFocus: false,
  projectName: '',
  projectPath: null,
};

type EditOp = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll';

export class AppMenu {
  private state: MenuState = INITIAL_MENU_STATE;

  constructor(private readonly deps: AppMenuDeps) {}

  getState(): MenuState {
    return this.state;
  }

  setState(state: MenuState): void {
    const changed = JSON.stringify(state) !== JSON.stringify(this.state);
    this.state = state;
    if (changed) this.rebuild();
  }

  /**
   * Polecenia edycji trafiają tam, gdzie jest fokus: do strony testowanej
   * aplikacji (przeglądarka osadzona), do pola tekstowego panelu albo – gdy
   * fokus jest na drzewie projektu – do edytora projektu (kroki).
   */
  private edit(op: EditOp, command: MenuCommand | null): void {
    const win = this.deps.window();
    if (!win) return;
    const focused = webContents.getFocusedWebContents();
    if (focused && focused.id !== win.webContents.id) {
      focused[op]();
      return;
    }
    if (this.state.textFocus || !command) {
      win.webContents[op]();
      return;
    }
    this.deps.send(command);
  }

  rebuild(): void {
    Menu.setApplicationMenu(Menu.buildFromTemplate(this.template()));
  }

  private template(): MenuItemConstructorOptions[] {
    const s = this.state;
    const cmd = (command: MenuCommand, arg?: string) => () => this.deps.send(command, arg);
    const recording = s.recorder !== 'idle';
    const busy = recording || s.running;
    const isMac = process.platform === 'darwin';
    const recent = this.deps.recent();

    const stepTypeItem = (type: (typeof STEP_TYPES)[number]): MenuItemConstructorOptions => ({
      label: STEP_TYPE_LABELS[type],
      enabled: s.hasScenario,
      click: cmd('insert.step', type),
    });
    const actionTypes = STEP_TYPES.filter((t) => !(ASSERTION_TYPES as readonly string[]).includes(t) && !(WAIT_TYPES as readonly string[]).includes(t));

    const template: MenuItemConstructorOptions[] = [];
    if (isMac) {
      template.push({
        label: 'Test Recorder',
        submenu: [
          { role: 'about', label: 'O programie Test Recorder' },
          { type: 'separator' },
          { label: 'Ustawienia…', accelerator: 'CmdOrCtrl+,', click: cmd('tools.settings') },
          { type: 'separator' },
          { role: 'hide', label: 'Ukryj Test Recorder' },
          { role: 'hideOthers', label: 'Ukryj pozostałe' },
          { role: 'unhide', label: 'Pokaż wszystkie' },
          { type: 'separator' },
          { role: 'quit', label: 'Zakończ Test Recorder' },
        ],
      });
    }

    template.push({
      label: 'Plik',
      submenu: [
        { label: 'Nowy projekt', accelerator: 'CmdOrCtrl+Shift+N', enabled: !busy, click: cmd('file.newProject') },
        { label: 'Otwórz projekt…', accelerator: 'CmdOrCtrl+O', enabled: !busy, click: cmd('file.open') },
        {
          label: 'Ostatnie projekty',
          enabled: !busy && recent.length > 0,
          submenu: recent.length
            ? recent.map((r) => ({ label: `${r.name} — ${r.path}`, enabled: r.exists, click: cmd('file.openRecent', r.path) }))
            : [{ label: '(brak)', enabled: false }],
        },
        { type: 'separator' },
        { label: 'Zapisz projekt', accelerator: 'CmdOrCtrl+S', click: cmd('file.save') },
        { label: 'Zapisz projekt jako…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('file.saveAs') },
        { type: 'separator' },
        { label: 'Nowy scenariusz', accelerator: 'CmdOrCtrl+N', enabled: !recording, click: cmd('file.newScenario') },
        { label: 'Importuj scenariusze…', accelerator: 'CmdOrCtrl+I', enabled: !busy, click: cmd('file.import') },
        { label: 'Eksportuj scenariusze…', accelerator: 'CmdOrCtrl+E', click: cmd('file.export') },
        ...(isMac
          ? []
          : ([
              { type: 'separator' },
              { role: 'quit', label: 'Zakończ' },
            ] satisfies MenuItemConstructorOptions[])),
      ],
    });

    template.push({
      label: 'Edycja',
      submenu: [
        { label: 'Cofnij', accelerator: 'CmdOrCtrl+Z', click: () => this.edit('undo', 'edit.undo') },
        { label: 'Ponów', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => this.edit('redo', 'edit.redo') },
        { type: 'separator' },
        { label: 'Wytnij', accelerator: 'CmdOrCtrl+X', click: () => this.edit('cut', 'edit.cut') },
        { label: 'Kopiuj', accelerator: 'CmdOrCtrl+C', click: () => this.edit('copy', 'edit.copy') },
        { label: 'Wklej', accelerator: 'CmdOrCtrl+V', click: () => this.edit('paste', 'edit.paste') },
        { label: 'Zaznacz wszystko', accelerator: 'CmdOrCtrl+A', click: () => this.edit('selectAll', null) },
        { type: 'separator' },
        { label: 'Duplikuj', accelerator: 'CmdOrCtrl+D', enabled: s.hasScenario, click: cmd('edit.duplicate') },
        { label: 'Usuń', enabled: s.hasScenario, click: cmd('edit.delete') },
        { type: 'separator' },
        { label: 'Znajdź w projekcie', accelerator: 'CmdOrCtrl+F', click: cmd('edit.find') },
      ],
    });

    template.push({
      label: 'Wstaw',
      submenu: [
        { label: '🔍 Weryfikacja (wskaż element)…', accelerator: 'CmdOrCtrl+Shift+V', enabled: s.hasScenario || recording, click: cmd('insert.verify') },
        { label: '⏱ Oczekiwanie', accelerator: 'CmdOrCtrl+Shift+W', enabled: s.hasScenario || recording, click: cmd('insert.wait') },
        { type: 'separator' },
        { label: 'Akcja', enabled: s.hasScenario, submenu: actionTypes.map(stepTypeItem) },
        { label: 'Oczekiwanie', enabled: s.hasScenario, submenu: WAIT_TYPES.map(stepTypeItem) },
        { label: 'Weryfikacja (asercja)', enabled: s.hasScenario, submenu: ASSERTION_TYPES.map(stepTypeItem) },
        { type: 'separator' },
        { label: 'Przenieś krok w górę', accelerator: 'Alt+Up', enabled: s.hasStep, click: cmd('step.moveUp') },
        { label: 'Przenieś krok w dół', accelerator: 'Alt+Down', enabled: s.hasStep, click: cmd('step.moveDown') },
        { label: 'Włącz / pomiń krok', accelerator: 'CmdOrCtrl+/', enabled: s.hasStep, click: cmd('step.toggle') },
      ],
    });

    template.push({
      label: 'Uruchom',
      submenu: recording
        ? [
            s.recorder === 'recording'
              ? { label: 'Wstrzymaj nagrywanie', accelerator: 'F8', click: cmd('run.pause') }
              : { label: 'Wznów nagrywanie', accelerator: 'F8', click: cmd('run.pause') },
            { label: 'Zatrzymaj nagrywanie', accelerator: 'F9', click: cmd('run.stopRecording') },
          ]
        : [
            { label: '● Nagrywaj', accelerator: 'F9', enabled: !s.running, click: cmd('run.record') },
            { type: 'separator' },
            { label: '▶ Odtwórz scenariusz', accelerator: 'F5', enabled: !s.running && s.hasScenario, click: cmd('run.play') },
            { label: 'Odtwórz od zaznaczonego kroku', accelerator: 'F6', enabled: !s.running && s.hasStep, click: cmd('run.playFrom') },
            { label: 'Odtwórz do zaznaczonego kroku', accelerator: 'Shift+F6', enabled: !s.running && s.hasStep, click: cmd('run.playTo') },
            { label: 'Wykonaj zaznaczony krok', accelerator: 'F10', enabled: !s.running && s.hasStep, click: cmd('run.playStep') },
            { label: 'Odtwórz wszystkie scenariusze', accelerator: 'CmdOrCtrl+F5', enabled: !s.running, click: cmd('run.playAll') },
            { type: 'separator' },
            { label: '■ Zatrzymaj odtwarzanie', accelerator: 'Shift+F5', enabled: s.running, click: cmd('run.stop') },
          ],
    });

    // Raporty i ustawienia otwierają się w oknie nad obszarem roboczym – przeglądarka zostaje aktywna pod spodem.
    template.push({
      label: 'Narzędzia',
      submenu: [
        { label: 'Raporty z uruchomień…', accelerator: 'CmdOrCtrl+R', click: cmd('tools.reports') },
        { type: 'separator' },
        // na macOS skrót ⌘, ma już pozycja w menu aplikacji (konwencja systemu)
        { label: 'Ustawienia…', accelerator: isMac ? undefined : 'CmdOrCtrl+,', click: cmd('tools.settings') },
      ],
    });

    template.push({
      label: 'Widok',
      submenu: [
        { label: 'Panel projektu', accelerator: 'CmdOrCtrl+Shift+1', click: cmd('view.toggleTree') },
        { label: 'Panel właściwości', accelerator: 'CmdOrCtrl+Shift+2', click: cmd('view.toggleProps') },
        ...(this.deps.isPackaged ? [] : ([{ type: 'separator' }, { role: 'toggleDevTools', label: 'Narzędzia deweloperskie' }] satisfies MenuItemConstructorOptions[])),
      ],
    });

    template.push({
      label: 'Pomoc',
      submenu: [{ label: 'Skróty klawiszowe', click: cmd('help.shortcuts') }, ...(isMac ? [] : ([{ role: 'about', label: 'O programie' }] satisfies MenuItemConstructorOptions[]))],
    });

    return template;
  }
}
