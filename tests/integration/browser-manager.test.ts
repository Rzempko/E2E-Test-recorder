import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserManager } from '../../src/main/BrowserManager';
import { AppError } from '../../src/shared/errors';
import type { BrowserStatus } from '../../src/shared/types';
import { html, startServer, type TestServer } from '../fixtures/server';

let server: TestServer;
let tmp: string;
let manager: BrowserManager;

beforeAll(async () => {
  server = await startServer({
    '/': (_req, res) => html(res, '<h1>Start</h1><a href="/second">dalej</a>'),
    '/second': (_req, res) =>
      html(res, '<h1>Druga</h1><script>document.title = "Strona druga"</script>'),
  });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-bm-'));
  manager = new BrowserManager({ profileDir: join(tmp, 'browser-profile'), headless: true });
});

afterEach(async () => {
  await manager.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('BrowserManager', () => {
  it('uruchamia i zamyka przeglądarkę, emitując stany', async () => {
    const states: string[] = [];
    manager.onStatus((s) => states.push(s.state));

    const launched = await manager.launch();
    expect(launched.state).toBe('running');
    expect(launched.pageCount).toBeGreaterThanOrEqual(1);
    expect(manager.getContext()).not.toBeNull();

    const closed = await manager.close();
    expect(closed.state).toBe('stopped');
    expect(manager.getContext()).toBeNull();

    // statusy są emitowane asynchronicznie
    await new Promise((r) => setTimeout(r, 50));
    expect(states).toContain('launching');
    expect(states).toContain('running');
    expect(states).toContain('stopped');
  });

  it('równoległe wywołania launch używają jednej instancji', async () => {
    const [a, b] = await Promise.all([manager.launch(), manager.launch()]);
    expect(a.state).toBe('running');
    expect(b.state).toBe('running');
    expect(manager.getContext()?.pages().length).toBe(1);
  });

  it('navigate uruchamia przeglądarkę i otwiera stronę', async () => {
    const status = await manager.navigate(`${server.origin}/second`);
    expect(status.state).toBe('running');
    expect(status.activeUrl).toBe(`${server.origin}/second`);
    expect(status.activeTitle).toBe('Strona druga');
  });

  it('śledzi nawigację wywołaną z poziomu strony', async () => {
    await manager.navigate(server.origin);
    const updates: BrowserStatus[] = [];
    manager.onStatus((s) => updates.push(s));
    await manager.getActivePage()!.click('a');
    await manager.getActivePage()!.waitForURL(`${server.origin}/second`);
    await new Promise((r) => setTimeout(r, 100));
    expect(updates.some((u) => u.activeUrl === `${server.origin}/second`)).toBe(true);
  });

  it('odrzuca niepoprawny adres bez uruchamiania przeglądarki', async () => {
    await expect(manager.navigate('javascript:alert(1)')).rejects.toMatchObject({ code: 'INVALID_URL' });
    expect(manager.getStatus().state).toBe('stopped');
  });

  it('zgłasza błąd nawigacji dla nieosiągalnego adresu', async () => {
    const error = await manager.navigate('http://127.0.0.1:1/').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('NAVIGATION_FAILED');
    expect((error as AppError).message).toMatch(/Nie udało się otworzyć/);
    // przeglądarka działa dalej
    expect(manager.getStatus().state).toBe('running');
  });

  it('zamknięcie ostatniej karty przez użytkownika zamyka przeglądarkę', async () => {
    await manager.navigate(server.origin);
    await manager.getActivePage()!.close();
    await expect.poll(() => manager.getStatus().state, { timeout: 10_000 }).toBe('stopped');
  });

  it('zgłasza czytelny błąd, gdy Chromium nie istnieje', async () => {
    const broken = new BrowserManager({
      profileDir: join(tmp, 'other-profile'),
      headless: true,
      executablePath: join(tmp, 'nie-ma-takiego-pliku'),
    });
    await expect(broken.launch()).rejects.toMatchObject({ code: 'BROWSER_LAUNCH_FAILED' });
    expect(broken.getStatus().state).toBe('error');
    expect(broken.getStatus().error).toMatch(/Chromium|przeglądarki/);
  });
});
