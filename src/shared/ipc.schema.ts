import { z } from 'zod';
import type { EventChannel, InvokeChannel } from './ipc.channels';
import { ERROR_CODES } from './errors';
import { EnvironmentSchema } from './environment';
import { RecorderStatusSchema, StepWarningSchema } from './recording';
import { RunDetailSchema, RunnerStatusSchema, RunSummarySchema } from './run';
import { ImportCommitRequestSchema, ImportPreviewSchema, ImportResultSchema } from './pack';
import { ScenarioIdSchema, ScenarioSchema, SecretNameSchema, StepSchema, TargetSchema } from './scenario.schema';
import { OpenedProjectSchema, ProjectSchema, RecentProjectSchema } from './project.schema';
import { ContextMenuItemSchema, MenuCommandEventSchema, MenuStateSchema } from './menu';

// ---------------------------------------------------------------------------
// Modele danych przesyłane przez IPC
// ---------------------------------------------------------------------------

export const BrowserStateSchema = z.enum(['stopped', 'launching', 'running', 'closing', 'error']);

export const BrowserTabSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  url: z.string(),
  active: z.boolean(),
  loading: z.boolean(),
});

export const BrowserStatusSchema = z.object({
  state: BrowserStateSchema,
  activeUrl: z.string().nullable(),
  activeTitle: z.string().nullable(),
  pageCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
  tabs: z.array(BrowserTabSchema),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
});

export const SessionStateSchema = z.enum(['active', 'none', 'browserStopped', 'noPage']);

export const SessionStatusSchema = z.object({
  state: SessionStateSchema,
  origin: z.string().nullable(),
  cookieCount: z.number().int().nonnegative(),
  checkedAt: z.string(),
});

export const ConfigSourceSchema = z.enum(['cli', 'env', 'user', 'default']);

export const ConfigInfoSchema = z.object({
  configDir: z.string(),
  source: ConfigSourceSchema,
  defaultDir: z.string(),
  /** Katalog wybrany przez użytkownika, który zacznie obowiązywać po restarcie. */
  pendingDir: z.string().nullable(),
  /** Problem z katalogiem wskazanym przez użytkownika (użyto domyślnego). */
  warning: z.string().nullable(),
  appVersion: z.string(),
  paths: z.object({
    browserProfile: z.string(),
    database: z.string(),
    reports: z.string(),
  }),
});

export const ScenarioSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  stepCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  environmentId: z.string().nullable(),
});

export const ScenarioDetailSchema = z.object({
  scenario: ScenarioSchema,
  environmentId: z.string().nullable(),
});

export const SecretInfoSchema = z.object({ name: z.string(), updatedAt: z.string() });
export const StoredFileInfoSchema = z.object({
  id: z.string().regex(/^file-[a-z0-9]{16}$/),
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  updatedAt: z.string(),
});

export const PickedElementSchema = z.object({
  target: TargetSchema,
  warnings: z.array(StepWarningSchema),
  info: z.object({
    tag: z.string(),
    role: z.string().nullable(),
    name: z.string(),
    inputType: z.string().nullable(),
    text: z.string(),
  }),
  value: z.string().nullable(),
  checked: z.boolean().nullable(),
});

const EnvIdRequest = z.strictObject({ id: z.string().min(1).max(64) });
/** Scenariusze projektu z edytora – pełna walidacja w procesie main. */
const ExportRequest = z.strictObject({ scenarios: z.array(z.unknown()).min(1).max(1000) });
/** Scenariusze otwartego projektu (id i nazwa) – do wykrywania konfliktów importu. */
const ExistingScenarios = z.strictObject({
  existing: z.array(z.strictObject({ id: z.string().max(128), name: z.string().max(200) })).max(1000),
});
const ProjectIdRequest = z.strictObject({ projectId: ScenarioIdSchema });
const RunIdRequest = z.strictObject({ id: z.string().regex(/^run-[a-z0-9-]{1,64}$/) });

// ---------------------------------------------------------------------------
// Kontrakt kanałów: schemat żądania i odpowiedzi dla każdego kanału
// ---------------------------------------------------------------------------

const NoPayload = z.undefined();

export const NavigateRequestSchema = z.strictObject({
  url: z.string().trim().min(1).max(2048),
});

export const SessionCheckRequestSchema = z
  .strictObject({
    url: z.string().trim().min(1).max(2048).optional(),
  })
  .optional();

export const ipcContract = {
  'browser:launch': { request: NoPayload, response: BrowserStatusSchema },
  'browser:close': { request: NoPayload, response: BrowserStatusSchema },
  'browser:navigate': { request: NavigateRequestSchema, response: BrowserStatusSchema },
  'browser:getStatus': { request: NoPayload, response: BrowserStatusSchema },
  'browser:setViewport': {
    request: z.strictObject({
      x: z.number().min(0).max(100_000),
      y: z.number().min(0).max(100_000),
      width: z.number().min(0).max(100_000),
      height: z.number().min(0).max(100_000),
      visible: z.boolean(),
    }),
    response: z.object({ ok: z.boolean() }),
  },
  'browser:back': { request: NoPayload, response: BrowserStatusSchema },
  'browser:forward': { request: NoPayload, response: BrowserStatusSchema },
  'browser:reload': { request: NoPayload, response: BrowserStatusSchema },
  'browser:activateTab': { request: z.strictObject({ id: z.number().int().nonnegative() }), response: BrowserStatusSchema },
  'browser:closeTab': { request: z.strictObject({ id: z.number().int().nonnegative() }), response: BrowserStatusSchema },
  'session:check': { request: SessionCheckRequestSchema, response: SessionStatusSchema },
  'session:clearProfile': {
    request: NoPayload,
    response: z.object({ cleared: z.boolean() }),
  },
  'config:get': { request: NoPayload, response: ConfigInfoSchema },
  'config:chooseDirectory': {
    request: NoPayload,
    response: z.object({ changed: z.boolean(), config: ConfigInfoSchema }),
  },
  'config:resetToDefault': { request: NoPayload, response: ConfigInfoSchema },
  'app:relaunch': { request: NoPayload, response: z.object({ relaunching: z.boolean() }) },
  'recorder:start': { request: NoPayload, response: RecorderStatusSchema },
  'recorder:pause': { request: NoPayload, response: RecorderStatusSchema },
  'recorder:resume': { request: NoPayload, response: RecorderStatusSchema },
  'recorder:stop': { request: NoPayload, response: RecorderStatusSchema },
  'recorder:getStatus': { request: NoPayload, response: RecorderStatusSchema },
  'recorder:addSteps': { request: z.strictObject({ steps: z.array(StepSchema).min(1).max(20) }), response: RecorderStatusSchema },
  // ---------------------------------------------------------------- projekt
  /** Bez ścieżki – okno wyboru pliku; null = anulowano. */
  'project:open': { request: z.strictObject({ path: z.string().min(1).max(4096).optional() }), response: OpenedProjectSchema.nullable() },
  /** Projekt walidowany w procesie main (lista błędów dla edytora). path null lub saveAs = okno „Zapisz jako”. */
  'project:save': {
    request: z.strictObject({ project: z.unknown(), path: z.string().min(1).max(4096).nullable(), saveAs: z.boolean() }),
    response: z.object({ project: ProjectSchema, path: z.string() }).nullable(),
  },
  /** Ostatnio otwarty projekt (przy starcie aplikacji). */
  'project:restore': { request: NoPayload, response: OpenedProjectSchema.nullable() },
  'project:recent': { request: NoPayload, response: z.array(RecentProjectSchema) },
  'project:getEnvironment': { request: ProjectIdRequest, response: z.object({ environmentId: z.string().nullable() }) },
  'project:setEnvironment': {
    request: ProjectIdRequest.extend({ environmentId: z.string().min(1).max(64).nullable() }),
    response: z.object({ environmentId: z.string().nullable() }),
  },
  /** Scenariusze zapisane w bazie przez poprzednią wersję aplikacji (do przeniesienia do projektu). */
  'project:legacyScenarios': { request: NoPayload, response: z.array(ScenarioSchema) },
  // ---------------------------------------------------------------- okno
  'app:menuState': { request: MenuStateSchema, response: z.object({ ok: z.boolean() }) },
  'app:contextMenu': { request: z.strictObject({ items: z.array(ContextMenuItemSchema).min(1).max(40) }), response: z.object({ id: z.string().nullable() }) },
  /** Zamknięcie okna po obsłużeniu niezapisanych zmian. */
  'app:closeWindow': { request: NoPayload, response: z.object({ closing: z.boolean() }) },
  'environments:list': { request: NoPayload, response: z.array(EnvironmentSchema) },
  'environments:save': { request: z.unknown(), response: EnvironmentSchema },
  'environments:delete': { request: EnvIdRequest, response: z.object({ deleted: z.boolean() }) },
  'environments:chooseFilesDir': { request: NoPayload, response: z.object({ path: z.string().nullable() }) },
  'secrets:list': { request: NoPayload, response: z.array(SecretInfoSchema) },
  'secrets:set': {
    request: z.strictObject({ name: SecretNameSchema, value: z.string().max(10_000) }),
    response: z.array(SecretInfoSchema),
  },
  'secrets:delete': { request: z.strictObject({ name: SecretNameSchema }), response: z.array(SecretInfoSchema) },
  'files:list': { request: NoPayload, response: z.array(StoredFileInfoSchema) },
  'files:add': { request: NoPayload, response: z.array(StoredFileInfoSchema) },
  'files:delete': { request: z.strictObject({ id: z.string().regex(/^file-[a-z0-9]{16}$/) }), response: z.array(StoredFileInfoSchema) },
  'picker:pick': { request: NoPayload, response: PickedElementSchema },
  'picker:cancel': { request: NoPayload, response: z.object({ cancelled: z.boolean() }) },
  'selector:test': { request: z.strictObject({ target: TargetSchema }), response: z.object({ count: z.number().int() }) },
  'runner:start': {
    request: z.strictObject({
      scenario: z.unknown(),
      /** Scenariusze wykonywane krokami „Wykonaj scenariusz” (zależności, także pośrednie). */
      library: z.array(z.unknown()).max(1000).optional(),
      projectId: ScenarioIdSchema,
      range: z.strictObject({ from: z.number().int().min(0), to: z.number().int().min(0) }).optional(),
    }),
    response: RunnerStatusSchema,
  },
  'runner:stop': { request: NoPayload, response: RunnerStatusSchema },
  'runner:getStatus': { request: NoPayload, response: RunnerStatusSchema },
  'runs:list': {
    request: z.strictObject({ scenarioId: ScenarioIdSchema.optional() }).optional(),
    response: z.array(RunSummarySchema),
  },
  'runs:get': { request: RunIdRequest, response: RunDetailSchema },
  'runs:delete': { request: RunIdRequest, response: z.object({ deleted: z.boolean() }) },
  'runs:screenshot': {
    request: z.strictObject({ id: RunIdRequest.shape.id, file: z.string().regex(/^step-\d{3}\.png$/) }),
    response: z.object({ dataUrl: z.string() }),
  },
  'runs:openFolder': { request: RunIdRequest, response: z.object({ opened: z.boolean() }) },
  'export:check': { request: ExportRequest, response: z.object({ warnings: z.array(z.string()) }) },
  'export:save': {
    request: ExportRequest.extend({ format: z.enum(['scenario', 'pack']), fileName: z.string().max(200) }),
    response: z.object({ path: z.string().nullable() }),
  },
  'import:choose': { request: ExistingScenarios, response: ImportPreviewSchema.nullable() },
  'import:commit': {
    request: ImportCommitRequestSchema,
    response: z.object({ cancelled: z.boolean(), result: ImportResultSchema.nullable(), scenarios: z.array(ScenarioSchema) }),
  },
  'import:takePending': { request: ExistingScenarios, response: ImportPreviewSchema.nullable() },
  'import:cancel': { request: z.strictObject({ token: z.string().max(60) }), response: z.object({ cancelled: z.boolean() }) },
} as const satisfies Record<InvokeChannel, { request: z.ZodType; response: z.ZodType }>;

export const eventContract = {
  'browser:status': BrowserStatusSchema,
  'recorder:status': RecorderStatusSchema,
  'runner:status': RunnerStatusSchema,
  /** Plik otwarty z systemu (dwuklik / „Otwórz za pomocą”) – podgląd importu. */
  'import:opened': z.object({ path: z.string() }),
  /** Polecenie z menu aplikacji. */
  'menu:command': MenuCommandEventSchema,
  /** Plik projektu otwarty z systemu (dwuklik) – panel sprawdza niezapisane zmiany. */
  'project:openRequested': z.object({ path: z.string() }),
} as const satisfies Record<EventChannel, z.ZodType>;

// ---------------------------------------------------------------------------
// Koperta odpowiedzi
// ---------------------------------------------------------------------------

export const IpcErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  issues: z
    .array(z.object({ path: z.array(z.union([z.string(), z.number()])), stepIndex: z.number().nullable(), message: z.string() }))
    .optional(),
});

export type IpcError = z.infer<typeof IpcErrorSchema>;

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };

export type IpcRequest<C extends InvokeChannel> = z.input<(typeof ipcContract)[C]['request']>;
export type IpcResponse<C extends InvokeChannel> = z.output<(typeof ipcContract)[C]['response']>;
export type IpcEventPayload<E extends EventChannel> = z.output<(typeof eventContract)[E]>;
