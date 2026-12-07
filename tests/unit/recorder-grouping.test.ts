import { describe, expect, it } from 'vitest';
import type { ValidInPageEvent } from '../../src/engine/EventCollector';
import { Recorder, type RecorderInput } from '../../src/engine/Recorder';
import type { InPageCandidate } from '../../src/engine/injected/selectorGenerator';
import type { Step } from '../../src/shared/scenario.schema';

/** Strony i elementy jako proste obiekty; resolver zwraca pierwszego kandydata. */
type FakePage = { name: string };
const main: FakePage = { name: 'main' };
const popup: FakePage = { name: 'popup' };

const cand = (name: string): InPageCandidate[] => [{ locator: { strategy: 'testId', value: name }, count: 1 }];

let clock = 1_000;

function recorder() {
  const r = new Recorder<FakePage, string>({
    resolver: {
      resolve: async (_ref, candidates) => ({ target: { ...candidates[0]!.locator }, warnings: [] }),
    },
    now: () => clock,
  });
  r.start({ page: main, url: 'https://crm.test/app/customers?x=1' });
  return r;
}

function dom(kind: ValidInPageEvent['kind'], el: string | null, extra: Partial<ValidInPageEvent> = {}, page: FakePage = main): RecorderInput<FakePage, string> {
  return {
    kind: 'dom',
    page,
    elementKey: el,
    ref: el,
    event: { kind, key: el ? 1 : null, info: null, candidates: el ? cand(el) : [], at: clock, ...extra },
  };
}

async function feed(r: Recorder<FakePage, string>, ...inputs: RecorderInput<FakePage, string>[]): Promise<Step[]> {
  for (const i of inputs) {
    clock += 10;
    await r.handle(i);
  }
  return r.stop();
}

const strip = (steps: Step[]) => steps.map(({ id: _id, ...s }) => s);

describe('Recorder – grupowanie zdarzeń', () => {
  it('start: navigate do bieżącego adresu, względnie do originu', async () => {
    expect(strip(await feed(recorder()))).toEqual([{ type: 'navigate', url: '/app/customers?x=1' }]);
  });

  it('wiele zdarzeń input = jeden fill z wartością końcową (zatwierdzany przy change)', async () => {
    const steps = await feed(
      recorder(),
      dom('input', 'name', { value: 'T' }),
      dom('input', 'name', { value: 'Te' }),
      dom('input', 'name', { value: 'Tes' }),
      dom('input', 'name', { value: 'Test' }),
      dom('change', 'name'),
    );
    expect(strip(steps).slice(1)).toEqual([{ type: 'fill', target: { strategy: 'testId', value: 'name' }, value: 'Test' }]);
  });

  it('przejście do innego pola zatwierdza poprzedni fill (bez change/blur)', async () => {
    const steps = await feed(
      recorder(),
      dom('input', 'a', { value: '1' }),
      dom('input', 'b', { value: '2' }),
      dom('input', 'b', { value: '22' }),
    );
    expect(strip(steps).slice(1).map((s) => (s.type === 'fill' ? s.value : s.type))).toEqual(['1', '22']);
  });

  it('kliknięcie zatwierdza wpisywaną wartość przed krokiem click', async () => {
    const steps = await feed(recorder(), dom('input', 'name', { value: 'Acme' }), dom('click', 'save'));
    expect(strip(steps).slice(1).map((s) => s.type)).toEqual(['fill', 'click']);
  });

  it('powrót do tego samego pola zaraz po wpisie aktualizuje wartość (bez duplikatu)', async () => {
    const steps = await feed(
      recorder(),
      dom('input', 'name', { value: 'Ac' }),
      dom('blur', 'name'),
      dom('input', 'name', { value: 'Acme' }),
      dom('blur', 'name'),
    );
    expect(strip(steps).slice(1)).toEqual([{ type: 'fill', target: { strategy: 'testId', value: 'name' }, value: 'Acme' }]);
  });

  it('wartość wrażliwa → odwołanie do sekretu', async () => {
    const r = recorder();
    const steps = await feed(r, dom('input', 'pwd', { sensitive: true, secretName: 'LOGIN_PASSWORD' }), dom('submit', null));
    expect(strip(steps)[1]).toMatchObject({ type: 'fill', value: { secret: 'LOGIN_PASSWORD' } });
  });

  it('niepoprawna nazwa sekretu ze strony jest zastępowana bezpieczną', async () => {
    const steps = await feed(recorder(), dom('input', 'pwd', { sensitive: true, secretName: 'x; DROP' }), dom('submit', null));
    expect(strip(steps)[1]).toMatchObject({ value: { secret: 'SECRET' } });
  });

  it('Enter: fill + press', async () => {
    const steps = await feed(recorder(), dom('input', 'q', { value: 'Alfa' }), dom('press', 'q', { pressKey: 'Enter' }));
    expect(strip(steps).slice(1)).toEqual([
      { type: 'fill', target: { strategy: 'testId', value: 'q' }, value: 'Alfa' },
      { type: 'press', target: { strategy: 'testId', value: 'q' }, key: 'Enter' },
    ]);
  });

  it('skrót klawiszowy bez celu; niepoprawny klawisz pomijany', async () => {
    const steps = await feed(recorder(), dom('press', null, { pressKey: 'Control+S' }), dom('press', null, { pressKey: '<script>' }));
    expect(strip(steps).slice(1)).toEqual([{ type: 'press', key: 'Control+S' }]);
  });

  it('dwuklik zastępuje dwa poprzedzające kliknięcia', async () => {
    const steps = await feed(recorder(), dom('click', 'row'), dom('click', 'row'), dom('dblclick', 'row'));
    expect(strip(steps).slice(1)).toEqual([{ type: 'click', target: { strategy: 'testId', value: 'row' }, clickCount: 2 }]);
  });

  it('dwuklik nie usuwa kliknięć w inne elementy', async () => {
    const steps = await feed(recorder(), dom('click', 'other'), dom('click', 'row'), dom('click', 'row'), dom('dblclick', 'row'));
    expect(strip(steps).slice(1).map((s) => (s.type === 'click' ? `${(s.target as { value: string }).value}x${s.clickCount ?? 1}` : ''))).toEqual([
      'otherx1',
      'rowx2',
    ]);
  });

  it('check/uncheck tego samego pola – zostaje ostatni stan', async () => {
    const steps = await feed(recorder(), dom('check', 'cb', { checked: true }), dom('check', 'cb', { checked: false }));
    expect(strip(steps).slice(1)).toEqual([{ type: 'uncheck', target: { strategy: 'testId', value: 'cb' } }]);
  });

  it('select tego samego pola – zostaje ostatni wybór', async () => {
    const steps = await feed(
      recorder(),
      dom('select', 's', { options: [{ value: 'a', label: 'A' }] }),
      dom('select', 's', { options: [{ value: 'b', label: 'B' }] }),
    );
    expect(strip(steps).slice(1)).toEqual([{ type: 'select', target: { strategy: 'testId', value: 's' }, options: [{ value: 'b', label: 'B' }] }]);
  });

  it('upload: tylko nazwy plików, bez ścieżek', async () => {
    const steps = await feed(recorder(), dom('upload', 'f', { files: ['C:\\fakepath\\umowa.pdf', '../../etc/passwd', '..'] }));
    expect(strip(steps)[1]).toMatchObject({ type: 'upload', files: ['umowa.pdf', 'passwd'] });
  });

  it('nawigacja z paska adresu: względna dla tego samego originu, absolutna dla innego', async () => {
    const steps = await feed(
      recorder(),
      { kind: 'userNavigate', page: main, url: 'https://crm.test/app/orders' },
      { kind: 'userNavigate', page: main, url: 'https://sso.example.com/login' },
    );
    expect(strip(steps).slice(1)).toEqual([
      { type: 'navigate', url: '/app/orders' },
      { type: 'navigate', url: 'https://sso.example.com/login' },
    ]);
  });

  it('popup: alias, opensPage w kliknięciu, kroki w karcie, zamknięcie', async () => {
    const steps = await feed(
      recorder(),
      dom('click', 'open'),
      { kind: 'pageOpened', page: popup, opener: main },
      dom('click', 'approve', {}, popup),
      { kind: 'pageClosed', page: popup },
    );
    expect(strip(steps).slice(1)).toEqual([
      { type: 'click', target: { strategy: 'testId', value: 'open' }, opensPage: 'popup-1' },
      { type: 'click', target: { strategy: 'testId', value: 'approve' }, page: 'popup-1' },
      { type: 'closePage', page: 'popup-1' },
    ]);
  });

  it('karta bez powiązania z kliknięciem dostaje ostrzeżenie', async () => {
    const r = recorder();
    await r.handle({ kind: 'pageOpened', page: popup, opener: null });
    await r.handle(dom('click', 'x', {}, popup));
    const status = r.getStatus();
    await r.stop();
    expect(status.steps[1]!.step).toMatchObject({ page: 'tab-1' });
    expect(status.steps[1]!.warnings.map((w) => w.code)).toEqual(['untrackedPage']);
  });

  it('pauza zatwierdza wpis i ignoruje zdarzenia do wznowienia', async () => {
    const r = recorder();
    await r.handle(dom('input', 'a', { value: 'przed' }));
    await r.pause();
    await r.handle(dom('click', 'ignored'));
    await r.handle(dom('input', 'b', { value: 'ignored' }));
    await r.resume();
    await r.handle(dom('click', 'after'));
    const steps = await r.stop();
    expect(strip(steps).slice(1).map((s) => s.type + (s.type === 'click' ? `:${(s.target as { value: string }).value}` : ''))).toEqual([
      'fill',
      'click:after',
    ]);
  });

  it('stop zatwierdza oczekujący fill; po stopie zdarzenia są ignorowane', async () => {
    const r = recorder();
    await r.handle(dom('input', 'a', { value: 'x' }));
    const steps = await r.stop();
    expect(strip(steps).map((s) => s.type)).toEqual(['navigate', 'fill']);
    await r.handle(dom('click', 'late'));
    expect(r.getSteps()).toHaveLength(2);
  });

  it('każdy krok ma unikalny identyfikator', async () => {
    const steps = await feed(recorder(), ...Array.from({ length: 30 }, (_, i) => dom('click', `b${i}`)));
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });

  it('błąd resolvera nie zatrzymuje nagrywania', async () => {
    const r = new Recorder<FakePage, string>({
      resolver: {
        resolve: async (ref, c) => {
          if (ref === 'boom') throw new Error('element zniknął');
          return { target: { ...c[0]!.locator }, warnings: [] };
        },
      },
    });
    r.start({ page: main });
    await r.handle(dom('click', 'boom'));
    await r.handle(dom('click', 'ok'));
    expect(strip(await r.stop())).toEqual([{ type: 'click', target: { strategy: 'testId', value: 'ok' } }]);
  });
});
