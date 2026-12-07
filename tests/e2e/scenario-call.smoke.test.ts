import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { createProject } from '../../src/shared/project.schema';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';
import { launchApp, root, treeSteps, windowShot } from './helpers';

let server: TestServer;
let tmp: string;
const shots = join(root, 'test-results', 'screens');

beforeAll(async () => {
  server = await startCrmApp();
  tmp = mkdtempSync(join(tmpdir(), 'tr-e2e-call-'));
  mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('Krok „Wykonaj scenariusz” (smoke)', () => {
  it('dodanie kroku z innym scenariuszem → odtworzenie → kroki zagnieżdżone, powiązania, ostrzeżenie przy usuwaniu', async () => {
    const login = createScenario({
      id: 'logowanie-e2e001',
      name: 'Logowanie',
      steps: [
        { id: 'l1', type: 'navigate', url: `${server.origin}/login` },
        { id: 'l2', type: 'fill', target: { strategy: 'label', value: 'Użytkownik' }, value: 'jan' },
        { id: 'l3', type: 'click', target: { strategy: 'role', role: 'button', name: 'Zaloguj' } },
        { id: 'l4', type: 'waitForUrl', expected: '/customers', match: 'contains' },
      ],
    });
    const customers = createScenario({ id: 'klienci-e2e001', name: 'Klienci', steps: [] });
    const projectPath = join(tmp, 'wywolania.trproj');
    writeFileSync(projectPath, JSON.stringify(createProject('Wywołania', [login, customers])));

    const app = await launchApp(join(tmp, 'config'), [projectPath]);
    try {
      const { ui } = app;
      await expect.poll(() => ui.locator('.tree-scenario .tree-label').allInnerTexts(), { timeout: 15_000 }).toEqual(['Logowanie', 'Klienci']);

      // dodanie kroku „Wykonaj scenariusz” w scenariuszu „Klienci”
      await ui.locator('.tree-scenario').filter({ hasText: 'Klienci' }).click();
      await ui.locator('.props-panel').getByLabel('Typ nowego kroku').selectOption('runScenario');
      await ui.locator('.props-panel').getByRole('button', { name: '+ Dodaj krok' }).click();
      const picker = ui.getByLabel('Wykonywany scenariusz');
      await picker.waitFor();
      // bez wyboru – błąd kroku
      await expect.poll(() => ui.locator('.tree-step.invalid').count()).toBe(1);
      await picker.selectOption('logowanie-e2e001');
      await expect.poll(() => treeSteps(ui)).toContain('Wykonaj scenariusz „Logowanie”');
      expect(await ui.locator('.tree-step.invalid').count()).toBe(0);

      // ▶ Odtwórz „Klienci” – wykonuje kroki „Logowania”
      await ui.locator('.tree-scenario').filter({ hasText: 'Klienci' }).click();
      await ui.locator('.toolbar').getByRole('button', { name: 'Odtwórz', exact: true }).click();
      await expect.poll(() => ui.locator('.props-run').getAttribute('data-run-status'), { timeout: 30_000 }).toBe('passed');
      await expect.poll(() => ui.getByLabel('Adres URL').inputValue()).toContain('/customers');

      // krok: wyniki kroków wywołanego scenariusza
      await ui.locator('.tree-step').filter({ hasText: 'Wykonaj scenariusz' }).click();
      await expect.poll(() => ui.locator('.props-children summary').innerText()).toContain('4/4 OK');
      await ui.locator('.props-children').evaluate((el) => ((el as HTMLDetailsElement).open = true));
      await ui.locator('.props-panel').screenshot({ path: join(shots, '9-scenario-call-step.png') });
      await windowShot(app.app, ui, join(shots, '9-scenario-call.png'));

      // „Logowanie”: lista miejsc użycia
      await ui.locator('.tree-scenario').filter({ hasText: 'Logowanie' }).click();
      await expect.poll(() => ui.locator('.props-panel').innerText()).toContain('Używany w');

      // usunięcie używanego scenariusza wymaga potwierdzenia – „Anuluj” zostawia go
      let confirmText = '';
      ui.once('dialog', (d) => {
        confirmText = d.message();
        void d.dismiss();
      });
      await ui.locator('.props-panel').getByRole('button', { name: 'Usuń', exact: true }).click();
      await expect.poll(() => confirmText).toContain('jest wykonywany w: „Klienci”');
      expect(await ui.locator('.tree-scenario .tree-label').allInnerTexts()).toEqual(['Logowanie', 'Klienci']);
    } finally {
      await app.close();
    }
  }, 120_000);
});
