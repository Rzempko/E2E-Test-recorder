import { z } from 'zod';

/**
 * Format scenariusza – własny, niezależny od Playwright model danych (DSL).
 *
 * Zasady:
 *  - schematy są ścisłe (strictObject): nieznane pola i typy kroków są błędem,
 *    zgodność wsteczną zapewniają migracje (MigrationService), nie luźna walidacja;
 *  - nowy typ kroku = nowy element unii StepSchema + handler w Runnerze
 *    (TypeScript wymusza obsługę każdego typu);
 *  - zmiana niekompatybilna = podbicie SCENARIO_VERSION + migracja.
 */

export const SCENARIO_FORMAT = 'test-recorder-scenario';
export const SCENARIO_VERSION = 1;

// ---------------------------------------------------------------- podstawy

export const ScenarioIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'Identyfikator może zawierać litery, cyfry, „-” i „_” (maks. 128 znaków)');

export const StepIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Identyfikator kroku może zawierać litery, cyfry, „-” i „_” (maks. 64 znaki)');

export const SecretNameSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'Nazwa sekretu: wielkie litery, cyfry i „_”, zaczyna się literą');

export const PageAliasSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Niepoprawny alias karty');

const shortText = z.string().max(1000);
const longText = z.string().max(10_000);

/** Wartość tekstowa: literał albo odwołanie do lokalnego sekretu (nigdy nie zapisywanego w scenariuszu). */
export const TextValueSchema = z.union([longText, z.strictObject({ secret: SecretNameSchema })]);

export const ARIA_ROLES = [
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell',
  'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion',
  'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell',
  'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee',
  'math', 'meter', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'none',
  'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row',
  'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status',
  'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox',
  'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem',
] as const;

export const AriaRoleSchema = z.enum(ARIA_ROLES);

// ---------------------------------------------------------------- lokalizatory

export const LOCATOR_STRATEGIES = [
  'testId', 'role', 'label', 'placeholder', 'text', 'attribute', 'css', 'xpath',
] as const;

const TestIdLocator = z.strictObject({ strategy: z.literal('testId'), value: shortText.min(1) });
const RoleLocator = z.strictObject({
  strategy: z.literal('role'),
  role: AriaRoleSchema,
  name: shortText.optional(),
  exact: z.boolean().optional(),
});
const LabelLocator = z.strictObject({ strategy: z.literal('label'), value: shortText.min(1), exact: z.boolean().optional() });
const PlaceholderLocator = z.strictObject({
  strategy: z.literal('placeholder'),
  value: shortText.min(1),
  exact: z.boolean().optional(),
});
const TextLocator = z.strictObject({ strategy: z.literal('text'), value: shortText.min(1), exact: z.boolean().optional() });
const AttributeLocator = z.strictObject({
  strategy: z.literal('attribute'),
  name: z.string().regex(/^[A-Za-z_][\w.:-]{0,99}$/, 'Niepoprawna nazwa atrybutu'),
  value: shortText,
});
const CssLocator = z.strictObject({ strategy: z.literal('css'), value: shortText.min(1) });
const XPathLocator = z.strictObject({ strategy: z.literal('xpath'), value: shortText.min(1) });

const locatorMembers = [
  TestIdLocator, RoleLocator, LabelLocator, PlaceholderLocator, TextLocator, AttributeLocator, CssLocator, XPathLocator,
] as const;

export const LocatorSchema = z.discriminatedUnion('strategy', locatorMembers);

const targetExtras = {
  /** Selektory zapasowe zarejestrowane podczas nagrywania. */
  alternatives: z.array(LocatorSchema).max(10).optional(),
  /** Ścieżka ramek iframe od strony głównej do ramki elementu. */
  frame: z.array(LocatorSchema).min(1).max(5).optional(),
  /** Indeks wśród dopasowań – ostateczność, gdy żaden selektor nie jest unikalny. */
  nth: z.number().int().min(0).max(10_000).optional(),
};

export const TargetSchema = z.discriminatedUnion('strategy', [
  TestIdLocator.extend(targetExtras),
  RoleLocator.extend(targetExtras),
  LabelLocator.extend(targetExtras),
  PlaceholderLocator.extend(targetExtras),
  TextLocator.extend(targetExtras),
  AttributeLocator.extend(targetExtras),
  CssLocator.extend(targetExtras),
  XPathLocator.extend(targetExtras),
]);

// ---------------------------------------------------------------- kroki

const stepBase = {
  id: StepIdSchema,
  description: z.string().max(500).optional(),
  /** Alias karty; brak = karta główna („main”). */
  page: PageAliasSchema.optional(),
  timeoutMs: z.number().int().min(100).max(600_000).optional(),
  /** Krok pomijany przy odtwarzaniu. */
  disabled: z.boolean().optional(),
};

const UrlSchema = z.string().min(1).max(2048);
export const MatchModeSchema = z.enum(['exact', 'contains', 'regex']);
export const ModifierSchema = z.enum(['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift']);
export const FileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?!\.{1,2}$)[^/\\:*?"<>|\u0000-\u001f]+$/, 'Nazwa pliku nie może zawierać ścieżki ani znaków specjalnych');
export const FileIdSchema = z.string().regex(/^file-[a-z0-9]{16}$/, 'Niepoprawny identyfikator pliku');

const NavigateStep = z.strictObject({ ...stepBase, type: z.literal('navigate'), url: UrlSchema });
const ClickStep = z.strictObject({
  ...stepBase,
  type: z.literal('click'),
  target: TargetSchema,
  button: z.enum(['left', 'right', 'middle']).optional(),
  clickCount: z.number().int().min(1).max(3).optional(),
  modifiers: z.array(ModifierSchema).max(5).optional(),
  /** Kliknięcie otwiera nową kartę/okno o podanym aliasie. */
  opensPage: PageAliasSchema.optional(),
});
const FillStep = z.strictObject({ ...stepBase, type: z.literal('fill'), target: TargetSchema, value: TextValueSchema });
const PressStep = z.strictObject({
  ...stepBase,
  type: z.literal('press'),
  target: TargetSchema.optional(),
  key: z.string().regex(/^[\w+\-]{1,40}$/, 'Niepoprawny klawisz'),
});
const SelectStep = z.strictObject({
  ...stepBase,
  type: z.literal('select'),
  target: TargetSchema,
  options: z
    .array(z.strictObject({ value: shortText, label: shortText.optional() }))
    .max(100),
});
const CheckStep = z.strictObject({ ...stepBase, type: z.literal('check'), target: TargetSchema });
const UncheckStep = z.strictObject({ ...stepBase, type: z.literal('uncheck'), target: TargetSchema });
const UploadStep = z.strictObject({
  ...stepBase,
  type: z.literal('upload'),
  target: TargetSchema,
  files: z.array(FileNameSchema).max(20),
  fileIds: z.array(FileIdSchema).max(20).optional(),
});
const HoverStep = z.strictObject({ ...stepBase, type: z.literal('hover'), target: TargetSchema });
const WaitForStep = z.strictObject({
  ...stepBase,
  type: z.literal('waitFor'),
  target: TargetSchema,
  state: z.enum(['visible', 'hidden', 'attached', 'detached']),
});
const ClosePageStep = z.strictObject({ ...stepBase, type: z.literal('closePage') });

/**
 * Wykonanie innego scenariusza projektu jako kroku (np. „Logowanie”).
 * Odwołanie po identyfikatorze – zmiany w scenariuszu wywoływanym działają
 * od razu we wszystkich scenariuszach, które go używają. Kroki wywołanego
 * scenariusza działają na tych samych kartach (alias „main” itd.).
 */
const RunScenarioStep = z.strictObject({
  ...stepBase,
  type: z.literal('runScenario'),
  scenarioId: z
    .string()
    .min(1, { message: 'Wybierz scenariusz do wykonania', abort: true })
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'Niepoprawny identyfikator scenariusza'),
});

// oczekiwanie
/** Stała pauza – ostateczność, gdy aplikacja nie daje sygnału gotowości (animacje, opóźnione zapisy). */
const WaitStep = z.strictObject({ ...stepBase, type: z.literal('wait'), durationMs: z.number().int().min(0).max(600_000) });
/** Czekanie na stan ładowania strony (np. po wysłaniu formularza bez nawigacji z paska adresu). */
const WaitForLoadStep = z.strictObject({
  ...stepBase,
  type: z.literal('waitForLoad'),
  state: z.enum(['load', 'domcontentloaded', 'networkidle']),
});
/** Czekanie, aż adres strony będzie pasował do wzorca (np. przekierowanie po zapisie). */
const WaitForUrlStep = z.strictObject({ ...stepBase, type: z.literal('waitForUrl'), expected: UrlSchema, match: MatchModeSchema });

// asercje
const AssertVisible = z.strictObject({ ...stepBase, type: z.literal('assertVisible'), target: TargetSchema });
const AssertHidden = z.strictObject({ ...stepBase, type: z.literal('assertHidden'), target: TargetSchema });
const AssertEnabled = z.strictObject({ ...stepBase, type: z.literal('assertEnabled'), target: TargetSchema });
const AssertDisabled = z.strictObject({ ...stepBase, type: z.literal('assertDisabled'), target: TargetSchema });
const AssertChecked = z.strictObject({
  ...stepBase,
  type: z.literal('assertChecked'),
  target: TargetSchema,
  checked: z.boolean(),
});
const AssertText = z.strictObject({
  ...stepBase,
  type: z.literal('assertText'),
  target: TargetSchema,
  expected: longText,
  match: MatchModeSchema,
});
const AssertValue = z.strictObject({
  ...stepBase,
  type: z.literal('assertValue'),
  target: TargetSchema,
  expected: TextValueSchema,
  match: MatchModeSchema,
});
const AssertUrl = z.strictObject({ ...stepBase, type: z.literal('assertUrl'), expected: UrlSchema, match: MatchModeSchema });
const AssertCount = z.strictObject({
  ...stepBase,
  type: z.literal('assertCount'),
  target: TargetSchema,
  expected: z.number().int().min(0).max(100_000),
  operator: z.enum(['eq', 'gte', 'lte']).optional(),
});

export const StepSchema = z.discriminatedUnion('type', [
  NavigateStep, ClickStep, FillStep, PressStep, SelectStep, CheckStep, UncheckStep, UploadStep, HoverStep,
  WaitForStep, ClosePageStep, RunScenarioStep, WaitStep, WaitForLoadStep, WaitForUrlStep,
  AssertVisible, AssertHidden, AssertEnabled, AssertDisabled, AssertChecked, AssertText, AssertValue, AssertUrl,
  AssertCount,
]);

export const ScenarioSchema = z
  .strictObject({
    format: z.literal(SCENARIO_FORMAT),
    version: z.literal(SCENARIO_VERSION),
    id: ScenarioIdSchema,
    name: z.string().trim().min(1, 'Nazwa scenariusza jest wymagana').max(200),
    description: z.string().max(5000).optional(),
    /** Adres, na którym nagrano scenariusz (informacyjnie). Odtwarzanie używa lokalnego środowiska. */
    baseUrl: z.string().max(2048).regex(/^https?:\/\/\S+$/i, "baseUrl musi być adresem http(s)").optional(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
    steps: z.array(StepSchema).max(2000),
  })
  .superRefine((scenario, ctx) => {
    const seen = new Map<string, number>();
    scenario.steps.forEach((step, index) => {
      const prev = seen.get(step.id);
      if (prev !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'id'],
          message: `Zduplikowany identyfikator kroku „${step.id}” (krok ${prev + 1} i ${index + 1})`,
        });
      } else {
        seen.set(step.id, index);
      }
    });
  });

export type Locator = z.infer<typeof LocatorSchema>;
export type LocatorStrategy = Locator['strategy'];
export type Target = z.infer<typeof TargetSchema>;
export type TextValue = z.infer<typeof TextValueSchema>;
export type AriaRole = z.infer<typeof AriaRoleSchema>;
export type Step = z.infer<typeof StepSchema>;
export type StepType = Step['type'];
export type StepOf<T extends StepType> = Extract<Step, { type: T }>;
export type Scenario = z.infer<typeof ScenarioSchema>;
export type MatchMode = z.infer<typeof MatchModeSchema>;
export type Modifier = z.infer<typeof ModifierSchema>;

export const STEP_TYPES = StepSchema.options.map((o) => o.shape.type.value) as StepType[];

export const ASSERTION_TYPES = [
  'assertVisible', 'assertHidden', 'assertEnabled', 'assertDisabled', 'assertChecked', 'assertText', 'assertValue',
  'assertUrl', 'assertCount',
] as const satisfies readonly StepType[];

/** Kroki oczekiwania (narzędzie „⏱ Oczekiwanie”). */
export const WAIT_TYPES = ['wait', 'waitFor', 'waitForLoad', 'waitForUrl'] as const satisfies readonly StepType[];

export function isWait(step: Step): boolean {
  return (WAIT_TYPES as readonly string[]).includes(step.type);
}

export function isAssertion(step: Step): boolean {
  return (ASSERTION_TYPES as readonly string[]).includes(step.type);
}

export function isScenarioCall(step: Step): step is Extract<Step, { type: 'runScenario' }> {
  return step.type === 'runScenario';
}

export function stepTarget(step: Step): Target | undefined {
  return 'target' in step ? step.target : undefined;
}
