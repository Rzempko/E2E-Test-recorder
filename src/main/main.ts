import '../shared/zodSetup';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type MessageBoxOptions } from 'electron';
import { version as APP_VERSION } from '../../package.json';
import { AppError } from '../shared/errors';
import type { EventChannel } from '../shared/ipc.channels';
import type { ConfigInfo } from '../shared/types';
import { AppServices } from './AppServices';
import { AppMenu } from './AppMenu';
import type { MenuCommand } from '../shared/menu';
import { PROJECT_EXTENSION } from '../shared/project.schema';
import {
  configPaths,
  defaultConfigDir,
  ensureWritableDir,
  resolveConfigDir,
  writePointer,
  type ConfigDirResolution,
} from './ConfigLocation';
import { createLocalKeyCodec } from './LocalKeyCodec';
import { EmbeddedBrowser, electronCookieStore } from './EmbeddedBrowser';
import { exportWarnings } from '../import-export/ExportService';
import { createIpcDispatcher, registerIpcHandlers, type IpcHandlerMap } from './IpcHandlers';
import { Logger } from './Logger';
import type { SecretCodec } from './SessionManager';
import { MAX_STORED_FILE_BYTES } from './FileStore';

// ---------------------------------------------------------------------------
// Katalog konfiguracji – ustalany przed czymkolwiek innym
// ---------------------------------------------------------------------------

// Plik wskaźnika leży w systemowym katalogu aplikacji (stała lokalizacja),
// bo sam katalog konfiguracji może być zmieniony przez użytkownika.
const pointerFile = join(app.getPath('userData'), 'config-location.json');
const home = homedir();

let resolution: ConfigDirResolution = resolveConfigDir({
  argv: process.argv,
  env: process.env,
  homeDir: home,
  cwd: process.cwd(),
  pointerFile,
});

let configError: string | null = null;
try {
  ensureWritableDir(resolution.dir);
} catch (error) {
  // Wybrany katalog jest niedostępny (np. odłączony dysk) – wracamy do domyślnego
  // i informujemy użytkownika w Ustawieniach.
  configError = error instanceof Error ? error.message : String(error);
  resolution = { dir: defaultConfigDir(home), source: 'default', warnings: resolution.warnings };
  ensureWritableDir(resolution.dir);
}

// Testy automatyczne: bez systemowych okien pęku kluczy (macOS).
// Bez pęku kluczy macOS: Chromium nie pyta o dostęp do „Test Recorder Safe Storage”
// (cookies profilu szyfruje stałym kluczem, jak w Linuksie bez keyringu),
// a sekrety aplikacji szyfrujemy własnym kluczem lokalnym (LocalKeyCodec).
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');

const paths = configPaths(resolution.dir);
// Dane własne Electrona (cache, partycja przeglądarki osadzonej, blokada
// pojedynczej instancji) w katalogu konfiguracji – każdy katalog konfiguracji
// to niezależny „profil” aplikacji.
app.setPath('userData', paths.electronData);
app.setPath('sessionData', paths.electronData);

// ---------------------------------------------------------------------------
// CDP dla Playwrighta (przeglądarka osadzona). Port wyłącznie na interfejsie
// lokalnym; numer wybiera system (0), chyba że testy wskażą stały port.
// ---------------------------------------------------------------------------

const debugPortEnv = process.env['E2E_TEST_REC_DEBUG_PORT'] ?? '';
app.commandLine.appendSwitch('remote-debugging-port', /^\d{4,5}$/.test(debugPortEnv) ? debugPortEnv : '0');
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
const devToolsPortFile = join(paths.electronData, 'DevToolsActivePort');
rmSync(devToolsPortFile, { force: true });

async function cdpEndpoint(): Promise<string> {
  for (let i = 0; i < 200; i++) {
    if (existsSync(devToolsPortFile)) {
      const port = readFileSync(devToolsPortFile, 'utf8').split('\n')[0]?.trim();
      if (port && /^\d+$/.test(port)) return `http://127.0.0.1:${port}`;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Przeglądarka wbudowana nie udostępniła portu sterowania (DevToolsActivePort).');
}

const BROWSER_PARTITION = 'persist:browser';

const logger = new Logger(paths.logs);
for (const w of resolution.warnings) logger.warn(w);
if (configError) logger.error(configError);
logger.info(`Katalog konfiguracji: ${paths.root} (źródło: ${resolution.source})`);

// ---------------------------------------------------------------------------
// Pojedyncza instancja – dwa procesy nie mogą dzielić profilu Chromium
// ---------------------------------------------------------------------------

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) app.quit();

let mainWindow: BrowserWindow | null = null;
let pendingDir: string | null = null;

// ---------------------------------------------------------------------------
// Pliki .trscenario / .trpack otwierane z systemu (dwuklik, „Otwórz za pomocą”)
// ---------------------------------------------------------------------------

const IMPORT_FILE = /\.(trscenario|trpack)$/i;
const PROJECT_FILE = new RegExp(`\\.${PROJECT_EXTENSION}$`, 'i');

function fileFromArgv(argv: readonly string[], pattern: RegExp): string | null {
  return argv.slice(1).find((a) => !a.startsWith('-') && pattern.test(a) && existsSync(a)) ?? null;
}

/** Plik czekający na podgląd importu do chwili, gdy panel będzie gotowy. */
let pendingImportPath: string | null = fileFromArgv(process.argv, IMPORT_FILE);
/** Projekt wskazany przy uruchomieniu (dwuklik na .trproj) – ma pierwszeństwo przed ostatnio otwartym. */
let pendingProjectPath: string | null = fileFromArgv(process.argv, PROJECT_FILE);
/** Panel zgłosił gotowość (project:restore) – kolejne pliki wysyłamy zdarzeniem. */
let rendererReady = false;

function focusWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function openSystemFile(path: string): void {
  if (PROJECT_FILE.test(path)) {
    if (rendererReady) send('project:openRequested', { path });
    else pendingProjectPath = path;
  } else if (IMPORT_FILE.test(path)) {
    pendingImportPath = path;
    if (rendererReady) send('import:opened', { path });
  }
  focusWindow();
}

app.on('second-instance', (_event, argv) => {
  focusWindow();
  const file = fileFromArgv(argv, PROJECT_FILE) ?? fileFromArgv(argv, IMPORT_FILE);
  if (file) openSystemFile(file);
});

// macOS: zdarzenie może nadejść przed gotowością aplikacji
app.on('open-file', (event, path) => {
  event.preventDefault();
  openSystemFile(path);
});

// ---------------------------------------------------------------------------
// Usługi
// ---------------------------------------------------------------------------

let services: AppServices;
let embedded: EmbeddedBrowser;

function send(channel: EventChannel, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

const appMenu = new AppMenu({
  window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  send: (command: MenuCommand, arg?: string) => send('menu:command', arg === undefined ? { command } : { command, arg }),
  recent: () => (services ? services.projects.recent() : []),
  isPackaged: app.isPackaged,
});

function initServices(): void {
  const browserSession = session.fromPartition(BROWSER_PARTITION);
  // Testowany system nie dostaje uprawnień (kamera, lokalizacja, powiadomienia…)
  // poza bezpiecznym zapisem do schowka i pełnym ekranem.
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen']);
  browserSession.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
  browserSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

  services = new AppServices({
    paths,
    appVersion: APP_VERSION,
    codec: createLocalKeyCodec(paths.secretKey),
    browser: (hooks) => {
      embedded = new EmbeddedBrowser({ partition: BROWSER_PARTITION, cdpEndpoint, hooks, log: (m) => logger.warn(m) });
      return embedded;
    },
    sessionStorage: {
      cookieStore: () => electronCookieStore(browserSession),
      clearStorage: async () => {
        await browserSession.clearStorageData();
        await browserSession.clearCache();
        await browserSession.clearAuthCache();
      },
    },
    log: (m) => logger.warn(m),
  });
  services.recording.recorder.onChange((status) => send('recorder:status', status));
  services.browser.onStatus((status) => send('browser:status', status));
  services.runner.onChange((status) => send('runner:status', status));
}

function configInfo(): ConfigInfo {
  return {
    configDir: paths.root,
    source: resolution.source,
    defaultDir: defaultConfigDir(home),
    pendingDir,
    warning: configError,
    appVersion: APP_VERSION,
    paths: {
      browserProfile: paths.browserProfile,
      database: paths.database,
      reports: paths.reports,
    },
  };
}

async function confirm(options: Omit<MessageBoxOptions, 'buttons' | 'defaultId' | 'cancelId'> & { confirmLabel: string }): Promise<boolean> {
  const { confirmLabel, ...rest } = options;
  const box: MessageBoxOptions = { type: 'warning', ...rest, buttons: ['Anuluj', confirmLabel], defaultId: 0, cancelId: 0 };
  const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, box) : await dialog.showMessageBox(box);
  return response === 1;
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

const rendererDevUrl = process.env['ELECTRON_RENDERER_URL'];
const rendererIndex = join(__dirname, '../renderer/index.html');
const rendererFileUrl = pathToFileURL(rendererIndex).href;

function isTrustedSender(sender: { webContentsId: number; url: string }): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (sender.webContentsId !== mainWindow.webContents.id) return false;
  if (!app.isPackaged && rendererDevUrl) {
    return sender.url.startsWith(`${new URL(rendererDevUrl).origin}/`);
  }
  return sender.url === rendererFileUrl || sender.url.startsWith(`${rendererFileUrl}#`) || sender.url.startsWith(`${rendererFileUrl}?`);
}

function relaunchApp(): void {
  // Wersja portable (Windows) uruchamia się z katalogu tymczasowego – restart
  // musi wskazać oryginalny plik .exe.
  const portableExe = process.env['PORTABLE_EXECUTABLE_FILE'];
  const args = process.argv.slice(1).filter((a) => !a.startsWith('--config-dir'));
  if (portableExe) app.relaunch({ execPath: portableExe, args });
  else app.relaunch({ args });
  app.exit(0);
}

let lastDir: string | null = null;

/** Nazwa pliku z nazwy scenariusza (bez znaków niedozwolonych w Windows/macOS). */
function safeFileName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `_${cleaned}` : cleaned).slice(0, 120) || 'scenariusz';
}

const PROJECT_FILTERS = [{ name: 'Projekt Test Recorder', extensions: [PROJECT_EXTENSION] }];

async function chooseProjectSavePath(name: string, current: string | null): Promise<string | null> {
  const options = {
    title: 'Zapisz projekt',
    defaultPath: current ?? join(lastDir ?? app.getPath('documents'), `${safeFileName(name)}.${PROJECT_EXTENSION}`),
    filters: PROJECT_FILTERS,
  };
  const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return null;
  const path = PROJECT_FILE.test(result.filePath) ? result.filePath : `${result.filePath}.${PROJECT_EXTENSION}`;
  lastDir = dirname(path);
  return path;
}

function openProjectFile(path: string) {
  const opened = services.projects.read(path);
  lastDir = dirname(path);
  logger.info(`Otwarto projekt ${path}`);
  appMenu.rebuild();
  return opened;
}

async function activePageOrThrow() {
  const page = await services.browser.ensureActivePage();
  if (!/^https?:/i.test(page.url())) {
    throw new AppError('BROWSER_NOT_RUNNING', 'Otwórz w przeglądarce stronę testowanego systemu.');
  }
  return page;
}

const handlers: IpcHandlerMap = {
  // ------------------------------------------------------------ przeglądarka
  'browser:launch': () => services.browser.launch(),
  'browser:close': async () => {
    await services.runner.dispose();
    if (services.recording.recorder.isActive()) await services.recording.stop();
    return services.browser.close();
  },
  'browser:navigate': ({ url }) => services.browser.navigate(url),
  'browser:getStatus': () => services.browser.getDetailedStatus(),
  'browser:setViewport': async (viewport) => {
    embedded.setViewport(viewport);
    return { ok: true };
  },
  'browser:back': async () => embedded.back(),
  'browser:forward': async () => embedded.forward(),
  'browser:reload': async () => embedded.reload(),
  'browser:activateTab': async ({ id }) => {
    const status = embedded.activate(id);
    await embedded.refreshActivePage();
    return status;
  },
  'browser:closeTab': async ({ id }) => {
    if (services.runner.isActive()) throw new AppError('RUNNER_BUSY', 'Nie zamykaj kart w trakcie odtwarzania.');
    return embedded.closeTab(id);
  },

  // ------------------------------------------------------------ sesja
  'session:check': async (req) => {
    const url = req?.url ?? services.browser.getActivePage()?.url() ?? null;
    return services.session.checkSession(services.browser.getContext(), url);
  },
  'session:clearProfile': async () => {
    const ok = await confirm({
      title: 'Wyczyść dane przeglądarki',
      message: 'Czy na pewno wyczyścić dane przeglądarki?',
      detail:
        'Zostaną usunięte wszystkie cookies, localStorage, pamięć podręczna i zapisana sesja. Po wyczyszczeniu trzeba będzie zalogować się ponownie. Otwarte karty zostaną zamknięte.',
      confirmLabel: 'Wyczyść dane',
    });
    if (!ok) return { cleared: false };
    await services.runner.dispose();
    if (services.recording.recorder.isActive()) await services.recording.stop();
    await services.browser.close();
    await services.session.clearProfile();
    logger.info('Dane przeglądarki wyczyszczone przez użytkownika.');
    await services.browser.launch();
    return { cleared: true };
  },

  // ------------------------------------------------------------ konfiguracja
  'config:get': async () => configInfo(),
  'config:chooseDirectory': async () => {
    const options = {
      title: 'Wybierz katalog konfiguracji',
      defaultPath: paths.root,
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'] as Array<'openDirectory' | 'createDirectory' | 'promptToCreate'>,
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const chosen = result.filePaths[0];
    if (result.canceled || !chosen) return { changed: false, config: configInfo() };
    ensureWritableDir(chosen);
    writePointer(pointerFile, chosen);
    pendingDir = chosen === paths.root ? null : chosen;
    logger.info(`Wybrano nowy katalog konfiguracji: ${chosen} (od następnego uruchomienia)`);
    return { changed: true, config: configInfo() };
  },
  'config:resetToDefault': async () => {
    writePointer(pointerFile, null);
    const def = defaultConfigDir(home);
    pendingDir = def === paths.root ? null : def;
    return configInfo();
  },
  'app:relaunch': async () => {
    await services.dispose();
    setImmediate(relaunchApp);
    return { relaunching: true };
  },

  // ------------------------------------------------------------ nagrywanie
  'recorder:start': async () => {
    services.assertNotRunning();
    const page = await services.browser.ensureActivePage();
    return services.recording.start(page);
  },
  'recorder:pause': () => services.recording.pause(),
  'recorder:resume': () => services.recording.resume(),
  'recorder:stop': async () => (await services.recording.stop()).status,
  'recorder:getStatus': async () => services.recording.recorder.getStatus(),
  'recorder:addSteps': async ({ steps }) => services.recording.addSteps(steps),

  // ------------------------------------------------------------ projekt
  'project:open': async ({ path }) => {
    let file = path;
    if (!file) {
      const options = {
        title: 'Otwórz projekt',
        defaultPath: lastDir ?? app.getPath('documents'),
        properties: ['openFile'] as Array<'openFile'>,
        filters: [...PROJECT_FILTERS, { name: 'Wszystkie pliki', extensions: ['*'] }],
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      file = result.filePaths[0];
      if (result.canceled || !file) return null;
    }
    return openProjectFile(file);
  },
  'project:save': async ({ project, path, saveAs }) => {
    // Walidacja przed oknem wyboru pliku – błędy widać od razu w edytorze.
    const valid = services.projects.validate(project);
    const target = saveAs || !path ? await chooseProjectSavePath(valid.name, path) : path;
    if (!target) return null;
    const saved = services.projects.write(target, valid);
    logger.info(`Zapisano projekt ${target} (${saved.scenarios.length} scenariuszy)`);
    appMenu.rebuild();
    return { project: saved, path: target };
  },
  'project:restore': async () => {
    rendererReady = true;
    const requested = pendingProjectPath;
    pendingProjectPath = null;
    const candidates = requested ? [requested] : services.projects.recent().filter((r) => r.exists).slice(0, 1).map((r) => r.path);
    for (const file of candidates) {
      try {
        return openProjectFile(file);
      } catch (error) {
        logger.warn(`Nie udało się otworzyć projektu ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return null;
  },
  'project:recent': async () => services.projects.recent(),
  'project:getEnvironment': async ({ projectId }) => ({ environmentId: services.projects.environmentFor(projectId)?.id ?? null }),
  'project:setEnvironment': async ({ projectId, environmentId }) => {
    services.projects.assignEnvironment(projectId, environmentId);
    return { environmentId: services.projects.environmentFor(projectId)?.id ?? null };
  },
  'project:legacyScenarios': async () => {
    const result = [];
    for (const summary of services.scenarios.list()) {
      try {
        result.push(services.scenarios.get(summary.id));
      } catch (error) {
        logger.warn(`Pominięto uszkodzony scenariusz ${summary.id}: ${String(error)}`);
      }
    }
    return result;
  },

  // ------------------------------------------------------------ okno i menu
  'app:menuState': async (state) => {
    appMenu.setState(state);
    if (mainWindow && !mainWindow.isDestroyed()) {
      const file = state.projectPath ? ` — ${state.projectPath}` : '';
      mainWindow.setTitle(`${state.dirty ? '• ' : ''}${state.projectName || 'Projekt bez nazwy'}${file} — Test Recorder`);
      if (process.platform === 'darwin') {
        mainWindow.setDocumentEdited(state.dirty);
        mainWindow.setRepresentedFilename(state.projectPath ?? '');
      }
    }
    return { ok: true };
  },
  'app:contextMenu': async ({ items }) => {
    const win = mainWindow;
    if (!win) return { id: null };
    return new Promise((resolveMenu) => {
      let chosen: string | null = null;
      const menu = Menu.buildFromTemplate(
        items.map((item) =>
          'separator' in item
            ? { type: 'separator' as const }
            : {
                label: item.label,
                enabled: item.enabled ?? true,
                ...(item.accelerator ? { accelerator: item.accelerator, registerAccelerator: false } : {}),
                click: () => {
                  chosen = item.id;
                },
              },
        ),
      );
      // Kliknięcie pozycji następuje przed zamknięciem menu.
      menu.popup({ window: win, callback: () => setImmediate(() => resolveMenu({ id: chosen })) });
    });
  },
  'app:closeWindow': async () => {
    closeConfirmed = true;
    setImmediate(() => mainWindow?.close());
    return { closing: true };
  },

  // ------------------------------------------------------------ środowiska
  'environments:list': async () => services.environments.list(),
  'environments:save': async (input) => services.environments.save(input),
  'environments:delete': async ({ id }) => {
    const env = services.environments.get(id);
    const ok = await confirm({
      title: 'Usuń środowisko',
      message: `Czy na pewno usunąć środowisko „${env.name}”?`,
      detail: 'Scenariusze przypisane do tego środowiska stracą przypisanie (same scenariusze pozostaną).',
      confirmLabel: 'Usuń',
    });
    if (!ok) return { deleted: false };
    services.environments.delete(id);
    return { deleted: true };
  },
  'environments:chooseFilesDir': async () => {
    const options = { title: 'Katalog plików testowych', properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
  },

  // ------------------------------------------------------------ sekrety (wartości nigdy nie wracają do renderera)
  'secrets:list': async () => services.secrets.list(),
  'secrets:set': async ({ name, value }) => {
    services.secrets.set(name, value);
    return services.secrets.list();
  },
  'secrets:delete': async ({ name }) => {
    services.secrets.delete(name);
    return services.secrets.list();
  },
  'files:list': async () => services.files.list(),
  'files:add': async () => {
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, { title: 'Dodaj pliki do biblioteki', properties: ['openFile', 'multiSelections'] })
      : await dialog.showOpenDialog({ title: 'Dodaj pliki do biblioteki', properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return services.files.list();
    for (const filePath of result.filePaths) {
      if (statSync(filePath).size > MAX_STORED_FILE_BYTES) throw new AppError('VALIDATION', `Plik „${basename(filePath)}” przekracza limit 25 MB.`);
    }
    for (const filePath of result.filePaths) {
      services.files.add(basename(filePath), 'application/octet-stream', readFileSync(filePath).toString('base64'));
    }
    return services.files.list();
  },
  'files:delete': async ({ id }) => {
    services.files.delete(id);
    return services.files.list();
  },

  // ------------------------------------------------------------ wskazywanie elementów
  'picker:pick': async () => {
    services.assertNotRunning();
    if (services.recording.recorder.getStatus().state === 'recording') {
      throw new AppError('RECORDER_BUSY', 'Wstrzymaj lub zatrzymaj nagrywanie przed wskazywaniem elementu.');
    }
    return services.picker.pick(await activePageOrThrow());
  },
  'picker:cancel': async () => {
    const active = services.picker.isActive();
    await services.picker.cancel();
    return { cancelled: active };
  },
  'selector:test': async ({ target }) => services.picker.test(await activePageOrThrow(), target),

  // ------------------------------------------------------------ odtwarzanie i raporty
  'runner:start': async ({ scenario, library, projectId, range }) => services.startScenario({ scenario, library, projectId, range }),
  'runner:stop': async () => services.runner.stop(),
  'runner:getStatus': async () => services.runner.getStatus(),
  'runs:list': async (req) => services.runs.list({ scenarioId: req?.scenarioId }),
  'runs:get': async ({ id }) => services.runs.get(id),
  'runs:delete': async ({ id }) => {
    const ok = await confirm({
      title: 'Usuń raport',
      message: 'Czy na pewno usunąć ten raport wraz ze zrzutami ekranu?',
      confirmLabel: 'Usuń',
    });
    if (!ok) return { deleted: false };
    return { deleted: services.runner.deleteRun(id) };
  },
  'runs:screenshot': async ({ id, file }) => ({ dataUrl: services.runner.screenshot(id, file) }),
  // ------------------------------------------------------------ eksport / import
  'export:check': async ({ scenarios }) => {
    const list = services.parseScenarios(scenarios);
    const leaks = services.secretLeaks(list).map((l) => `${l} – eksport zostanie zablokowany, zastąp ją odwołaniem do sekretu.`);
    return { warnings: [...leaks, ...exportWarnings(list)] };
  },
  'export:save': async ({ scenarios, format, fileName }) => {
    const base = safeFileName(fileName || `scenariusze-${new Date().toISOString().slice(0, 10)}`);
    const ext = format === 'scenario' ? 'trscenario' : 'trpack';
    const options = {
      title: format === 'scenario' ? 'Eksportuj scenariusz' : 'Eksportuj paczkę scenariuszy',
      defaultPath: join(lastDir ?? app.getPath('documents'), `${base}.${ext}`),
      filters: [{ name: format === 'scenario' ? 'Scenariusz Test Recorder' : 'Paczka scenariuszy Test Recorder', extensions: [ext] }],
    };
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { path: null };
    const path = result.filePath.toLowerCase().endsWith(`.${ext}`) ? result.filePath : `${result.filePath}.${ext}`;
    await services.exportScenarios(scenarios, format, path);
    lastDir = dirname(path);
    logger.info(`Wyeksportowano ${scenarios.length} scenariusz(y) do ${path}`);
    return { path };
  },
  'import:choose': async ({ existing }) => {
    const options = {
      title: 'Importuj scenariusze',
      defaultPath: lastDir ?? app.getPath('documents'),
      properties: ['openFile'] as Array<'openFile'>,
      filters: [
        { name: 'Scenariusze Test Recorder', extensions: ['trscenario', 'trpack'] },
        { name: 'Wszystkie pliki', extensions: ['*'] },
      ],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    lastDir = dirname(file);
    return services.projectImporter.previewFile(file, existing);
  },
  'import:takePending': async ({ existing }) => {
    const path = pendingImportPath;
    pendingImportPath = null;
    return path ? services.projectImporter.previewFile(path, existing) : null;
  },
  'import:commit': async (request) => {
    const replaced = services.projectImporter.replacements(request);
    if (replaced.length > 0) {
      const ok = await confirm({
        title: 'Zastąp scenariusze',
        message: `Czy na pewno zastąpić ${replaced.length === 1 ? 'istniejący scenariusz' : `istniejące scenariusze (${replaced.length})`}?`,
        detail: `${replaced.map((n) => `• ${n}`).join('\n')}\n\nObecna treść zostanie nadpisana w projekcie (zmianę można cofnąć, dopóki projekt nie zostanie zapisany).`,
        confirmLabel: 'Zastąp',
      });
      if (!ok) return { cancelled: true, result: null, scenarios: [] };
    }
    const { result, scenarios } = services.projectImporter.commit(request, { replaceConfirmed: replaced.length > 0 });
    logger.info(`Import do projektu: ${result.imported.length} scenariuszy, pominięto ${result.skipped}`);
    return { cancelled: false, result, scenarios };
  },
  'import:cancel': async ({ token }) => {
    services.projectImporter.cancel(token);
    return { cancelled: true };
  },

  'runs:openFolder': async ({ id }) => {
    const dir = services.runner.reportDir(id);
    if (!existsSync(dir)) return { opened: false };
    const error = await shell.openPath(dir);
    return { opened: error === '' };
  },
};

// ---------------------------------------------------------------------------
// Okno panelu
// ---------------------------------------------------------------------------

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    title: 'Test Recorder',
    show: false,
    backgroundColor: '#f4f5f7',
    autoHideMenuBar: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // Niezapisane zmiany w projekcie: Zapisz / Nie zapisuj / Anuluj.
  win.on('close', (event) => {
    if (closeConfirmed || !appMenu.getState().dirty) return;
    event.preventDefault();
    const response = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'Niezapisane zmiany',
      message: `Projekt „${appMenu.getState().projectName || 'bez nazwy'}” ma niezapisane zmiany.`,
      detail: 'Zapisać je przed zamknięciem?',
      buttons: ['Zapisz', 'Nie zapisuj', 'Anuluj'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 0) send('menu:command', { command: 'file.saveAndClose' });
    if (response === 1) {
      closeConfirmed = true;
      setImmediate(() => win.close());
    }
  });

  // Panel nie otwiera nowych okien ani nie nawiguje poza aplikację.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });

  if (!app.isPackaged && rendererDevUrl) void win.loadURL(rendererDevUrl);
  else void win.loadFile(rendererIndex);

  return win;
}

// ---------------------------------------------------------------------------
// Cykl życia
// ---------------------------------------------------------------------------

let quitting = false;
const DISPOSE_TIMEOUT_MS = 5000;
/** Użytkownik zdecydował o niezapisanych zmianach – okno można zamknąć. */
let closeConfirmed = false;

app.on('before-quit', (event) => {
  // Niezapisany projekt: najpierw pytanie przy zamykaniu okna (można anulować).
  if (!closeConfirmed && appMenu.getState().dirty && mainWindow && !mainWindow.isDestroyed()) {
    event.preventDefault();
    mainWindow.close();
    return;
  }
  if (quitting || !services) return;
  event.preventDefault();
  quitting = true;
  // Sprzątanie (przebieg, połączenie CDP, baza) ma limit czasu – zawieszone połączenie nie może blokować zamknięcia.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn(`Zamykanie: sprzątanie trwa dłużej niż ${DISPOSE_TIMEOUT_MS / 1000} s – zamykam bez czekania.`);
      resolve();
    }, DISPOSE_TIMEOUT_MS);
  });
  void Promise.race([services.dispose().catch((error) => logger.error(`Zamykanie: ${String(error)}`)), timeout]).finally(() => {
    clearTimeout(timer);
    app.quit();
  });
});

app.on('window-all-closed', () => app.quit());

if (hasLock) {
  void app.whenReady().then(() => {
    // Panel nie potrzebuje żadnych uprawnień (kamera, powiadomienia…).
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

    try {
      initServices();
      if (existsSync(paths.legacySecrets)) {
        logger.warn(`Znaleziono dawny plik sekretów ${paths.legacySecrets} (szyfrowany pękiem kluczy) – nie jest już używany. Ustaw sekrety ponownie w Ustawieniach.`);
      }
    } catch (error) {
      logger.error(`Inicjalizacja: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      dialog.showErrorBox('Test Recorder', `Nie udało się uruchomić aplikacji: ${error instanceof Error ? error.message : String(error)}`);
      app.exit(1);
      return;
    }
    const dispatch = createIpcDispatcher(handlers, isTrustedSender, (m) => logger.warn(m));
    registerIpcHandlers(ipcMain, dispatch);

    appMenu.rebuild();
    mainWindow = createMainWindow();
    embedded.attachWindow(mainWindow);
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    // Przeglądarka gotowa od razu po starcie (pusta karta).
    mainWindow.webContents.once('did-finish-load', () => {
      void services.browser.launch().catch((error) => logger.error(`Przeglądarka: ${String(error)}`));
    });
  });
}

process.on('unhandledRejection', (reason) => {
  logger.error(`Nieobsłużony błąd: ${reason instanceof Error ? reason.message : String(reason)}`);
});
