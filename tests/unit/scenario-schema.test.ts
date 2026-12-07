import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScenarioSchema, STEP_TYPES } from '../../src/shared/scenario.schema';
import { defaultStep } from '../../src/engine/ScenarioEngine';
import { toValidationIssues } from '../../src/shared/validation';

const example = () => JSON.parse(readFileSync(join(__dirname, '../fixtures/scenarios/customer-create.v1.json'), 'utf8'));

describe('ScenarioSchema', () => {
  it('akceptuje przykład ze specyfikacji', () => {
    const r = ScenarioSchema.safeParse(example());
    expect(r.success).toBe(true);
  });

  it('zawiera wszystkie wymagane asercje', () => {
    for (const t of ['assertVisible', 'assertHidden', 'assertText', 'assertValue', 'assertUrl', 'assertEnabled', 'assertDisabled', 'assertChecked', 'assertCount']) {
      expect(STEP_TYPES).toContain(t);
    }
  });

  it('wykrywa zduplikowane identyfikatory kroków', () => {
    const s = example();
    s.steps[2].id = 'step-1';
    const r = ScenarioSchema.safeParse(s);
    expect(r.success).toBe(false);
    const issues = toValidationIssues(r.error!);
    expect(issues[0]).toMatchObject({ stepIndex: 2 });
    expect(issues[0]!.message).toMatch(/krok 3.*Zduplikowany identyfikator/);
  });

  it.each([
    ['nieznany typ kroku', (s: any) => (s.steps[0].type = 'runJavaScript')],
    ['dodatkowe pole kroku', (s: any) => (s.steps[0].code = 'alert(1)')],
    ['dodatkowe pole scenariusza', (s: any) => (s.script = 'x')],
    ['niepoprawne id scenariusza', (s: any) => (s.id = '../../etc')],
    ['niepoprawne id kroku', (s: any) => (s.steps[0].id = 'a b')],
    ['nieznana strategia selektora', (s: any) => (s.steps[1].target = { strategy: 'js', value: 'x' })],
    ['nieznana rola', (s: any) => (s.steps[1].target.role = 'evil')],
    ['brak nazwy', (s: any) => (s.name = '  ')],
    ['zły format', (s: any) => (s.format = 'other')],
    ['zła data', (s: any) => (s.createdAt = 'wczoraj')],
    ['ścieżka w nazwie pliku uploadu', (s: any) => s.steps.push({ id: 'u', type: 'upload', target: { strategy: 'css', value: 'input' }, files: ['../x.pdf'] })],
    ['niepoprawna nazwa sekretu', (s: any) => (s.steps[2].value = { secret: 'lower' })],
    ['za długi tekst', (s: any) => (s.steps[2].value = 'x'.repeat(10_001))],
  ])('odrzuca: %s', (_n, mutate) => {
    const s = example();
    mutate(s);
    expect(ScenarioSchema.safeParse(s).success).toBe(false);
  });

  it('akceptuje sekret, ramki, alternatywy, nth', () => {
    const s = example();
    s.steps[2].value = { secret: 'LOGIN_PASSWORD' };
    s.steps[1].target = {
      strategy: 'role',
      role: 'button',
      name: 'Zapisz',
      alternatives: [{ strategy: 'testId', value: 'save' }],
      frame: [{ strategy: 'css', value: 'iframe#main' }],
      nth: 0,
    };
    expect(ScenarioSchema.safeParse(s).success).toBe(true);
  });

  it('domyślne kroki każdego typu po uzupełnieniu celu są poprawne', () => {
    for (const type of STEP_TYPES) {
      const step = defaultStep(type, { strategy: 'testId', value: 'x' });
      const s = { ...example(), steps: [step] };
      if (step.type === 'select') step.options = [{ value: 'a' }];
      if (step.type === 'runScenario') step.scenarioId = 'logowanie-abc123';
      const r = ScenarioSchema.safeParse(s);
      expect(r.success, `${type}: ${r.success ? '' : JSON.stringify(r.error.issues)}`).toBe(true);
    }
  });

  it('komunikaty walidacji są po polsku', () => {
    const s = example();
    s.name = '';
    const r = ScenarioSchema.safeParse(s);
    expect(toValidationIssues(r.error!)[0]!.message).toMatch(/Nazwa scenariusza jest wymagana/);
    const s2 = example();
    s2.steps[0].url = 42;
    expect(toValidationIssues(ScenarioSchema.safeParse(s2).error!)[0]!.message).toMatch(/krok 1 › url: Nieprawidłowe dane wejściowe/);
  });
});
