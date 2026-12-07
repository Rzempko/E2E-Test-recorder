import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserManager } from '../../src/main/BrowserManager';
import { configPaths, type ConfigPaths } from '../../src/main/ConfigLocation';
import { SessionManager, type SecretCodec } from '../../src/main/SessionManager';
import { html, parseCookies, startServer, type TestServer } from '../fixtures/server';

/**
 * Symulacja „zamknij aplikację → uruchom ponownie”: dwie niezależne
 * instancje BrowserManager/SessionManager na tym samym katalogu konfiguracji.
 */

let server: TestServer;
let tmp: string;
let paths: ConfigPaths;
const managers: BrowserManager[] = [];

// Kodek testowy, który faktycznie zmienia dane (sprawdza, że plik nie zawiera jawnych wartości).
const reverseCodec: SecretCodec = {
  kind: 'test-reverse',
  encode: (s) => Buffer.from(s).toString('base64').split('').reverse().join(''),
  decode: (s) => Buffer.from(s.split('').reverse().join(''), 'base64').toString(),
};

function startApp(codec: SecretCodec = reverseCodec) {
  const session = new SessionManager({
    configRoot: paths.root,
    profileDir: paths.browserProfile,
    sessionCookiesFile: paths.sessionCookies,
    codec,
  });
  const browser = new BrowserManager({ profileDir: paths.browserProfile, headless: true, hooks: [session] });
  managers.push(browser);
  return { session, browser };
}

beforeAll(async () => {
  server = await startServer({
    '/login': (_req, res) =>
      html(res, '<h1>Zalogowano</h1><script>localStorage.setItem("prefs", "dark")</script>', 200, {
        'set-cookie': [
          'SESSIONID=abc123; Path=/; HttpOnly', // sesyjne – Chromium go nie zachowa samodzielnie
          `remember=yes; Path=/; Max-Age=3600`, // trwałe
        ],
      }),
    '/whoami': (req, res) => {
      const cookies = parseCookies(req);
      html(res, `<pre id="who">${JSON.stringify(cookies)}</pre>`);
    },
    '/storage': (_req, res) => html(res, '<pre id="ls"></pre><script>ls.textContent = localStorage.getItem("prefs")</script>'),
  });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-session-'));
  paths = configPaths(tmp);
});

afterEach(async () => {
  for (const m of managers.splice(0)) await m.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function whoami(browser: BrowserManager): Promise<Record<string, string>> {
  await browser.navigate(`${server.origin}/whoami`);
  return JSON.parse(await browser.getActivePage()!.locator('#who').innerText()) as Record<string, string>;
}

describe('Trwałość sesji', () => {
  it('cookies sesyjne, trwałe i localStorage przetrwają restart aplikacji', async () => {
    const first = startApp();
    await first.browser.navigate(`${server.origin}/login`);
    expect(await whoami(first.browser)).toEqual({ SESSIONID: 'abc123', remember: 'yes' });
    await first.browser.close();

    // plik sesji nie przechowuje wartości jawnie
    const saved = readFileSync(paths.sessionCookies, 'utf8');
    expect(saved).not.toContain('abc123');

    const second = startApp();
    expect(await whoami(second.browser)).toEqual({ SESSIONID: 'abc123', remember: 'yes' });
    await second.browser.navigate(`${server.origin}/storage`);
    expect(await second.browser.getActivePage()!.locator('#ls').innerText()).toBe('dark');
  });

  it('bez mechanizmu SessionManager cookie sesyjne ginie (uzasadnienie modułu)', async () => {
    const plain = new BrowserManager({ profileDir: paths.browserProfile, headless: true });
    managers.push(plain);
    await plain.navigate(`${server.origin}/login`);
    await plain.close();
    const again = new BrowserManager({ profileDir: paths.browserProfile, headless: true });
    managers.push(again);
    const cookies = await whoami(again);
    expect(cookies.remember).toBe('yes');
    expect(cookies.SESSIONID).toBeUndefined();
  });

  it('checkSession raportuje stan sesji', async () => {
    const app = startApp();
    expect((await app.session.checkSession(app.browser.getContext(), server.origin)).state).toBe('browserStopped');

    await app.browser.navigate(`${server.origin}/whoami`);
    const before = await app.session.checkSession(app.browser.getContext(), app.browser.getActivePage()!.url());
    expect(before).toMatchObject({ state: 'none', cookieCount: 0, origin: server.origin });

    await app.browser.navigate(`${server.origin}/login`);
    const after = await app.session.checkSession(app.browser.getContext(), app.browser.getActivePage()!.url());
    expect(after).toMatchObject({ state: 'active', cookieCount: 2 });

    const blank = await app.session.checkSession(app.browser.getContext(), 'about:blank');
    expect(blank.state).toBe('noPage');
  });

  it('clearProfile usuwa sesję i localStorage', async () => {
    const first = startApp();
    await first.browser.navigate(`${server.origin}/login`);
    await first.browser.close();
    await first.session.clearProfile();
    expect(existsSync(paths.browserProfile)).toBe(false);
    expect(existsSync(paths.sessionCookies)).toBe(false);

    const second = startApp();
    expect(await whoami(second.browser)).toEqual({});
    await second.browser.navigate(`${server.origin}/storage`);
    expect(await second.browser.getActivePage()!.locator('#ls').innerText()).toBe('');
  });

  it('clearProfile odmawia usunięcia katalogu spoza konfiguracji', async () => {
    const evil = new SessionManager({
      configRoot: paths.root,
      profileDir: tmpdir(),
      sessionCookiesFile: paths.sessionCookies,
    });
    await expect(evil.clearProfile()).rejects.toThrow(/Odmowa/);
    const evil2 = new SessionManager({
      configRoot: join(paths.root, 'sub'),
      profileDir: join(paths.root, 'browser-profile'),
      sessionCookiesFile: paths.sessionCookies,
    });
    await expect(evil2.clearProfile()).rejects.toThrow(/Odmowa/);
  });

  it('uszkodzony plik sesji nie blokuje uruchomienia', async () => {
    writeFileSync(paths.sessionCookies, '{"version":1,"codec":"test-reverse","savedAt":"x","data":"śmieci"}');
    const app = startApp();
    const status = await app.browser.launch();
    expect(status.state).toBe('running');
    expect(existsSync(paths.sessionCookies)).toBe(false);
  });

  it('plik zapisany innym kodekiem jest pomijany', async () => {
    const first = startApp();
    await first.browser.navigate(`${server.origin}/login`);
    await first.browser.close();
    const other = startApp({ kind: 'other', encode: (s) => s, decode: (s) => s });
    const cookies = await whoami(other.browser);
    expect(cookies.SESSIONID).toBeUndefined();
  });
});
