import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readArchive } from '../../src/import-export/ArchiveService';
import { AppServices } from '../../src/main/AppServices';
import { configPaths } from '../../src/main/ConfigLocation';
import { plainCodec } from '../../src/main/SessionManager';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';

/**
 * Przeniesienie scenariusza między komputerami:
 * komputer A (własny katalog konfiguracji, serwer testowy A) nagrywa i eksportuje,
 * komputer B (inny katalog, serwer testowy B na innym porcie) importuje i odtwarza.
 */

let serverA: TestServer;
let serverB: TestServer;
let tmp: string;

beforeAll(async () => {
  serverA = await startCrmApp();
  serverB = await startCrmApp();
  tmp = mkdtempSync(join(tmpdir(), 'tr-ab-'));
});
afterAll(async () => {
  await serverA.close();
  await serverB.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PASSWORD_A = 'haslo-komputera-A-123';
const PASSWORD_B = 'haslo-komputera-B-456';

describe('Round-trip A → B', () => {
  it('nagranie na A → eksport .trpack → import na B → odtworzenie na serwerze B', async () => {
    const packPath = join(tmp, 'eksport.trpack');
    let scenarioId: string;

    // ------------------------------------------------------------ komputer A
    const a = new AppServices({ paths: configPaths(join(tmp, 'komputer-a')), codec: plainCodec, headless: true, appVersion: '0.1.0', stepTimeoutMs: 5000 });
    try {
      a.environments.save({ name: 'Test A', baseUrl: serverA.origin });
      // logowanie – sesja (cookie) w profilu przeglądarki A
      await a.browser.navigate(`${serverA.origin}/login`);
      const page = a.browser.getActivePage()!;
      await page.getByLabel('Użytkownik').fill('jan');
      await page.getByLabel('Hasło').fill('x');
      await page.getByRole('button', { name: 'Zaloguj' }).click();
      await page.waitForURL('**/customers');

      await a.browser.navigate(`${serverA.origin}/customers/new`);
      await a.recording.start(page);
      await page.getByLabel('Nazwa klienta').fill('Klient z A');
      await page.getByLabel('Hasło API').fill(PASSWORD_A);
      await page.getByRole('radio', { name: 'Przelew' }).check();
      await page.getByTestId('save-customer').click();
      await expect.poll(() => page.locator('#result').innerText()).toContain('Klient z A');
      await new Promise((r) => setTimeout(r, 150));
      await a.recording.settle();
      await a.recording.stop();

      const created = a.createScenario({ name: 'Nowy klient (A→B)', fromRecording: true });
      scenarioId = created.id;
      const fill = created.steps.find((s) => s.type === 'fill' && typeof s.value === 'object');
      expect(fill).toMatchObject({ value: { secret: expect.stringMatching(/^[A-Z][A-Z0-9_]*$/) } });
      const secretName = (fill as { value: { secret: string } }).value.secret;
      a.saveScenario({
        ...created,
        steps: [
          ...created.steps,
          { id: 'check-result', type: 'assertText', target: { strategy: 'css', value: '#result' }, expected: 'Zapisano pomyślnie: Klient z A', match: 'exact' },
          { id: 'check-pass', type: 'assertValue', target: { strategy: 'label', value: 'Hasło API' }, expected: { secret: secretName }, match: 'exact' },
        ],
      });
      a.secrets.set(secretName, PASSWORD_A);

      await a.startRun(scenarioId);
      const runA = (await a.runner.waitForIdle())!;
      expect(runA.error).toBeNull();
      expect(runA).toMatchObject({ status: 'passed', baseUrl: serverA.origin, environmentName: 'Test A' });

      await a.exportToFile([scenarioId], 'pack', packPath);
    } finally {
      await a.dispose();
    }

    // ------------------------------------------------------------ zawartość paczki
    const packBytes = readFileSync(packPath);
    const files = await readArchive(packBytes, () => true);
    const text = [...files.values()].map((b) => b.toString('utf8')).join('\n');
    expect(text).not.toContain(PASSWORD_A); // hasła nigdy
    expect(text).not.toContain('SESSIONID'); // cookies nigdy
    expect(text).not.toContain(join(tmp, 'komputer-a')); // ścieżki lokalne nigdy
    expect(text).not.toContain('Test A'); // środowiska są lokalne
    const scenarioJson = JSON.parse(files.get(`scenarios/${scenarioId!}.json`)!.toString());
    expect(scenarioJson.steps.filter((s: { type: string }) => s.type === 'navigate').map((s: { url: string }) => s.url)).toEqual(['/customers/new']);

    // ------------------------------------------------------------ komputer B
    const b = new AppServices({ paths: configPaths(join(tmp, 'komputer-b')), codec: plainCodec, headless: true, appVersion: '0.1.0', stepTimeoutMs: 5000 });
    try {
      const envB = b.environments.save({ name: 'Test B', baseUrl: serverB.origin });
      const preview = await b.importer.previewFile(packPath);
      expect(preview.items).toHaveLength(1);
      const item = preview.items[0]!;
      expect(item).toMatchObject({ status: 'ready', name: 'Nowy klient (A→B)', usesRelativeUrls: true });
      expect(item.secrets).toHaveLength(1);

      const result = b.importer.commit(
        { token: preview.token, items: [{ key: item.key, action: 'import' }], environmentId: envB.id },
        { replaceConfirmed: false },
      );
      expect(result.imported).toEqual([{ id: scenarioId!, name: 'Nowy klient (A→B)', action: 'import' }]);

      // bez sekretu na B – odtwarzanie nie startuje (czytelny błąd)
      await b.startRun(scenarioId!);
      const blocked = (await b.runner.waitForIdle())!;
      expect(blocked.status).toBe('error');
      expect(blocked.error).toContain(item.secrets[0]!);

      b.secrets.set(item.secrets[0]!, PASSWORD_B);
      await b.startRun(scenarioId!);
      const runB = (await b.runner.waitForIdle())!;
      expect(runB.error).toBeNull();
      expect(runB).toMatchObject({ status: 'passed', baseUrl: serverB.origin, environmentName: 'Test B' });
      const pageB = b.browser.getActivePage()!;
      expect(new URL(pageB.url()).origin).toBe(serverB.origin);

      // sesja A nie została przeniesiona
      await b.browser.navigate(`${serverB.origin}/whoami`);
      expect(await pageB.locator('#who').innerText()).toBe('{}');
    } finally {
      await b.dispose();
    }
  });
});
