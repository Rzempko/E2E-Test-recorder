import { RecordingSession } from '../engine/RecordingSession';
import { findSecretLeaks } from '../import-export/secretLeaks';
import { ElementPicker } from '../engine/ElementPicker';
import { addSteps, createScenario, touch } from '../engine/ScenarioEngine';
import { AppError } from '../shared/errors';
import type { Scenario } from '../shared/scenario.schema';
import { Database } from '../storage/Database';
import { EnvironmentRepository } from '../storage/EnvironmentRepository';
import { RunRepository } from '../storage/RunRepository';
import { ScenarioRepository } from '../storage/ScenarioRepository';
import { BrowserManager } from './BrowserManager';
import type { ConfigPaths } from './ConfigLocation';
import { ImportService } from '../import-export/ImportService';
import { ProjectImporter } from '../import-export/ProjectImporter';
import { ProjectService } from '../storage/ProjectService';
import { ScenarioSchema } from '../shared/scenario.schema';
import { toValidationIssues } from '../shared/validation';
import { exportPack, exportScenarioFile, exportWarnings, writeFileAtomic } from '../import-export/ExportService';
import { RunService } from './RunService';
import { SecretStore } from './SecretStore';
import { FileStore } from './FileStore';
import type { BrowserHost, BrowserLifecycleHooks } from './BrowserHost';
import { SessionManager, type CookieStore, type SecretCodec } from './SessionManager';
import type { BrowserContext } from 'playwright';

export interface AppServicesOptions {
  paths: ConfigPaths;
  codec: SecretCodec;
  headless?: boolean;
  extraArgs?: string[];
  appVersion?: string;
  /** Domyślny limit czasu kroku przy odtwarzaniu (ms). */
  stepTimeoutMs?: number;
  log?: (message: string) => void;
  /**
   * Przeglądarka. Domyślnie osobne Chromium Playwrighta (BrowserManager);
   * aplikacja przekazuje przeglądarkę osadzoną w oknie (EmbeddedBrowser).
   */
  browser?: (hooks: BrowserLifecycleHooks[]) => BrowserHost;
  /** Cookies i czyszczenie danych dla przeglądarki osadzonej (sesja Electrona). */
  sessionStorage?: { cookieStore: (context: BrowserContext) => CookieStore; clearStorage: () => Promise<void> };
}

/**
 * Wszystkie usługi aplikacji (bez zależności od Electrona) – proces main
 * tworzy jedną instancję; testy integracyjne mogą tworzyć własne.
 */
export class AppServices {
  readonly db: Database;
  readonly scenarios: ScenarioRepository;
  readonly environments: EnvironmentRepository;
  readonly secrets: SecretStore;
  readonly files: FileStore;
  readonly session: SessionManager;
  readonly recording: RecordingSession;
  readonly browser: BrowserHost;
  readonly picker: ElementPicker;
  readonly runs: RunRepository;
  readonly runner: RunService;
  readonly importer: ImportService;
  readonly projects: ProjectService;
  readonly projectImporter = new ProjectImporter();
  private readonly appVersion: string;

  constructor(options: AppServicesOptions) {
    const log = options.log ?? (() => undefined);
    const { paths } = options;
    this.db = new Database(paths.database);
    this.scenarios = new ScenarioRepository(this.db);
    this.environments = new EnvironmentRepository(this.db);
    this.secrets = new SecretStore(this.db, options.codec);
    this.files = new FileStore(this.db, options.codec);
    this.session = new SessionManager({
      configRoot: paths.root,
      profileDir: paths.browserProfile,
      sessionCookiesFile: paths.sessionCookies,
      codec: options.codec,
      log,
      ...(options.sessionStorage ?? {}),
    });
    this.recording = new RecordingSession(log, async (file) => this.files.add(file.name, file.mimeType, file.data).id);
    const hooks: BrowserLifecycleHooks[] = [this.session, this.recording];
    this.browser = options.browser
      ? options.browser(hooks)
      : new BrowserManager({
          profileDir: paths.browserProfile,
          headless: options.headless ?? false,
          extraArgs: options.extraArgs ?? [],
          hooks,
        });
    this.recording.collector.setPageFilter((page) => this.browser.isTestPage(page));
    this.browser.onUserNavigation((page, url) => this.recording.userNavigated(page, url));
    this.picker = new ElementPicker(this.recording.selectors);
    this.appVersion = options.appVersion ?? '0.0.0';
    this.importer = new ImportService({ db: this.db, scenarios: this.scenarios, environments: this.environments });
    this.projects = new ProjectService(this.db, this.environments);
    this.runs = new RunRepository(this.db);
    this.runner = new RunService({
      runs: this.runs,
      reportsDir: paths.reports,
      page: async () => {
        const page = await this.browser.ensureActivePage();
        const context = this.browser.getContext();
        if (!context) throw new AppError('BROWSER_NOT_RUNNING', 'Przeglądarka nie działa.');
        return { context, page };
      },
      secret: (name) => this.secrets.get(name),
      uploadFile: (id) => this.files.get(id),
      hasUploadFile: (id) => this.files.has(id),
      assertCanStart: () => {
        if (this.recording.recorder.isActive()) {
          throw new AppError('RECORDER_BUSY', 'Zatrzymaj nagrywanie przed odtwarzaniem scenariusza.');
        }
      },
      ...(options.stepTimeoutMs ? { stepTimeoutMs: options.stepTimeoutMs } : {}),
      log,
    });
  }

  /** Nagrywanie i wskazywanie elementów są niedostępne w trakcie odtwarzania. */
  assertNotRunning(): void {
    if (this.runner.isActive()) throw new AppError('RUNNER_BUSY', 'Trwa odtwarzanie scenariusza – poczekaj na koniec lub je zatrzymaj.');
  }

  /** Uruchamia scenariusz zapisany w bazie, w jego lokalnym środowisku. */
  startRun(scenarioId: string) {
    const scenario = this.scenarios.get(scenarioId);
    return this.runner.start({ scenario, environment: this.environments.environmentFor(scenarioId) });
  }

  /**
   * Uruchamia scenariusz otwartego projektu (szkic z edytora – nie trzeba
   * zapisywać projektu przed odtworzeniem) w środowisku przypisanym do projektu.
   */
  startScenario(input: { scenario: unknown; library?: unknown[] | undefined; projectId: string; range?: { from: number; to: number } | undefined }) {
    const parsed = ScenarioSchema.safeParse(input.scenario);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw new AppError('SCENARIO_INVALID', `Scenariusz zawiera błędy (${issues.length}) – popraw je przed odtworzeniem.`, { issues });
    }
    const scenario = parsed.data;
    const { range } = input;
    if (range && (range.from > range.to || range.to >= scenario.steps.length)) {
      throw new AppError('VALIDATION', 'Niepoprawny zakres kroków do odtworzenia.');
    }
    const library = (input.library ?? []).map((raw) => {
      const item = ScenarioSchema.safeParse(raw);
      if (!item.success) {
        const name = typeof raw === 'object' && raw !== null ? String((raw as { name?: unknown }).name ?? '') : '';
        throw new AppError('SCENARIO_INVALID', `Wykonywany scenariusz „${name}” zawiera błędy – popraw go przed odtworzeniem.`, {
          issues: toValidationIssues(item.error),
        });
      }
      return item.data;
    });
    return this.runner.start({ scenario, library, environment: this.projects.environmentFor(input.projectId), range });
  }

  /** Kroki ostatniego nagrania (po STOP). */
  private recordedSteps() {
    if (this.recording.recorder.isActive()) {
      throw new AppError('RECORDER_BUSY', 'Najpierw zatrzymaj nagrywanie.');
    }
    const status = this.recording.recorder.getStatus();
    return { steps: status.steps.map((s) => s.step), baseUrl: status.baseUrl };
  }

  createScenario(input: { name: string; description?: string; fromRecording: boolean }): Scenario {
    const recorded = input.fromRecording ? this.recordedSteps() : { steps: [], baseUrl: null };
    if (input.fromRecording && recorded.steps.length === 0) {
      throw new AppError('VALIDATION', 'Nagranie nie zawiera kroków.');
    }
    const scenario = createScenario({
      name: input.name,
      ...(input.description !== undefined ? { description: input.description } : {}),
      baseUrl: recorded.baseUrl,
      steps: recorded.steps,
    });
    return this.db.transaction(() => {
      const saved = this.scenarios.insert(scenario);
      // Środowisko o tym samym adresie bazowym, co nagranie – przypisujemy od razu.
      const base = recorded.baseUrl?.replace(/\/+$/, '');
      const match = base ? this.environments.list().find((e) => e.baseUrl === base) : undefined;
      if (match) this.environments.assign(saved.id, match.id);
      return saved;
    });
  }

  /** Dopisuje kroki ostatniego nagrania na końcu scenariusza. */
  appendRecording(id: string): Scenario {
    const { steps } = this.recordedSteps();
    if (steps.length === 0) throw new AppError('VALIDATION', 'Nagranie nie zawiera kroków.');
    const scenario = this.scenarios.get(id);
    return this.scenarios.save(touch(addSteps(scenario, steps)));
  }

  saveScenario(input: unknown): Scenario {
    const candidate = typeof input === 'object' && input !== null ? { ...(input as object), updatedAt: new Date().toISOString() } : input;
    return this.scenarios.save(candidate);
  }

  // ------------------------------------------------------------------ eksport

  /** Eksport scenariuszy projektu (przekazanych z edytora). */
  async exportScenarios(input: unknown[], format: 'scenario' | 'pack', path: string): Promise<void> {
    const list = this.parseScenarios(input);
    const leaks = this.secretLeaks(list);
    if (leaks.length > 0) {
      throw new AppError('EXPORT_FAILED', `Eksport zablokowany – scenariusz zawiera wartość lokalnego sekretu jako zwykły tekst:\n${leaks.join('\n')}\n\nZastąp ją odwołaniem do sekretu – sekrety są przechowywane wyłącznie lokalnie.`);
    }
    if (format === 'scenario' && list.length !== 1) {
      throw new AppError('VALIDATION', 'Plik .trscenario zawiera jeden scenariusz – dla wielu użyj paczki .trpack.');
    }
    const data = format === 'scenario' ? exportScenarioFile(list[0]!) : await exportPack(list, { appVersion: this.appVersion });
    writeFileAtomic(path, data);
  }

  /** Opisy miejsc, w których scenariusze zawierają wartość lokalnego sekretu (nazwy, nigdy wartości). */
  secretLeaks(scenarios: Scenario[]): string[] {
    return findSecretLeaks(scenarios, this.secrets.entries()).map(
      (l) => `„${l.scenario}”${l.step > 0 ? `, krok ${l.step}` : ''}: wartość sekretu ${l.secret}`,
    );
  }

  parseScenarios(input: unknown[]): Scenario[] {
    if (input.length === 0) throw new AppError('VALIDATION', 'Nie wybrano scenariuszy.');
    return input.map((raw) => {
      const parsed = ScenarioSchema.safeParse(raw);
      if (!parsed.success) {
        const name = typeof raw === 'object' && raw !== null ? String((raw as { name?: unknown }).name ?? '') : '';
        throw new AppError('SCENARIO_INVALID', `Scenariusz „${name}” zawiera błędy – popraw go przed eksportem.`, { issues: toValidationIssues(parsed.error) });
      }
      return parsed.data;
    });
  }

  private scenariosById(ids: string[]): Scenario[] {
    const unique = [...new Set(ids)];
    if (unique.length === 0) throw new AppError('VALIDATION', 'Nie wybrano scenariuszy do eksportu.');
    return unique.map((id) => this.scenarios.get(id));
  }

  exportWarnings(ids: string[]): string[] {
    return exportWarnings(this.scenariosById(ids));
  }

  /** Zapisuje scenariusz (.trscenario) albo paczkę (.trpack) do pliku. */
  async exportToFile(ids: string[], format: 'scenario' | 'pack', path: string): Promise<void> {
    const list = this.scenariosById(ids);
    if (format === 'scenario' && list.length !== 1) {
      throw new AppError('VALIDATION', 'Plik .trscenario zawiera jeden scenariusz – dla wielu użyj paczki .trpack.');
    }
    const data = format === 'scenario' ? exportScenarioFile(list[0]!) : await exportPack(list, { appVersion: this.appVersion });
    writeFileAtomic(path, data);
  }

  async dispose(): Promise<void> {
    await this.runner.dispose().catch(() => undefined);
    await this.browser.close().catch(() => undefined);
    this.db.close();
  }
}
