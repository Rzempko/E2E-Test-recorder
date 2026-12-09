import type { ElementInfo, InPageCandidate, SelectorGenerator } from './selectorGenerator';

/**
 * KOD WYKONYWANY W PRZEGLĄDARCE (samowystarczalny – patrz selectorGenerator.ts).
 *
 * Przechwytuje zaufane (isTrusted) zdarzenia użytkownika w fazie capture
 * i wysyła je do Node przez binding Playwrighta. Nie decyduje o krokach –
 * grupowaniem zajmuje się Recorder po stronie Node.
 *
 * Wartości pól wrażliwych (hasła, tokeny, PIN, dane kart) NIGDY nie opuszczają strony.
 */

export interface InjectedConfig {
  bindingName: string;
  globalName: string;
  testIdAttribute: string;
}

export type InPageEventKind =
  | 'click'
  | 'dblclick'
  | 'input'
  | 'change'
  | 'blur'
  | 'submit'
  | 'select'
  | 'check'
  | 'upload'
  | 'press';

export interface InPageEvent {
  kind: InPageEventKind;
  /** Klucz elementu – stały dla danego elementu w obrębie dokumentu. */
  key: number | null;
  info: ElementInfo | null;
  candidates: InPageCandidate[];
  value?: string;
  sensitive?: boolean;
  secretName?: string;
  options?: { value: string; label: string }[];
  checked?: boolean;
  files?: Array<string | { name: string; mimeType: string; data: string }>;
  uploadError?: string;
  pressKey?: string;
  button?: number;
  modifiers?: string[];
  at: number;
}

export interface PickResult {
  key: number;
  candidates: InPageCandidate[];
  info: ElementInfo;
  value: string | null;
  checked: boolean | null;
}

export interface RecorderGlobal {
  version: number;
  /** Uchwyt elementu o danym kluczu (do weryfikacji selektorów z Node). */
  element(key: number): Element | null;
  candidates(el: Element): InPageCandidate[];
  generator: SelectorGenerator;
  /** Tryb „Wskaż element”: podświetla element pod kursorem, zwraca kliknięty (null = Esc/anulowano). */
  pick(): Promise<PickResult | null>;
  cancelPick(): void;
}

export function installRecorder(
  cfg: InjectedConfig,
  createGenerator: (o: { testIdAttribute: string }) => SelectorGenerator,
): void {
  const w = window as unknown as Record<string, unknown>;
  // Strażnik na DOKUMENCIE, nie na oknie: Chromium używa ponownie obiektu window
  // przy pierwszej nawigacji z about:blank (np. popup z window.open), a nasłuch
  // musi zostać podpięty do każdego nowego dokumentu.
  const doc = document as unknown as Record<string, unknown>;
  if (doc[cfg.globalName]) return;
  Object.defineProperty(doc, cfg.globalName, { value: true, enumerable: false, configurable: false });

  const gen = createGenerator({ testIdAttribute: cfg.testIdAttribute });

  // ---------------------------------------------------------------- rejestr elementów

  const MAX_ELEMENTS = 300;
  const keyByElement = new WeakMap<Element, number>();
  const elementByKey = new Map<number, Element>();
  let nextKey = 1;

  const keyOf = (el: Element): number => {
    let key = keyByElement.get(el);
    if (key === undefined) {
      key = nextKey++;
      keyByElement.set(el, key);
    }
    // odświeżenie pozycji w rejestrze (LRU)
    elementByKey.delete(key);
    elementByKey.set(key, el);
    if (elementByKey.size > MAX_ELEMENTS) {
      const oldest = elementByKey.keys().next().value;
      if (oldest !== undefined) elementByKey.delete(oldest);
    }
    return key;
  };

  // ---------------------------------------------------------------- tryb „Wskaż element”

  let activePick: { finish: (r: PickResult | null) => void } | null = null;

  const pick = (): Promise<PickResult | null> => {
    activePick?.finish(null);
    return new Promise<PickResult | null>((resolve) => {
      const overlay = document.createElement('div');
      overlay.setAttribute('data-tr-overlay', '');
      overlay.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #2f5bea;background:rgba(47,91,234,.12);border-radius:3px;display:none;transition:all 40ms;';
      const label = document.createElement('div');
      label.setAttribute('data-tr-overlay', '');
      label.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;background:#1d2330;color:#fff;font:12px/1.4 system-ui,sans-serif;padding:3px 7px;border-radius:4px;max-width:420px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none;';
      const banner = document.createElement('div');
      banner.setAttribute('data-tr-overlay', '');
      banner.textContent = 'Test Recorder: kliknij element (Esc – anuluj)';
      banner.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;top:8px;left:50%;transform:translateX(-50%);background:#2f5bea;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:6px 12px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.25);';
      const host = document.documentElement;
      host.append(overlay, label, banner);
      let current: Element | null = null;

      const elementAt = (e: MouseEvent): Element | null => {
        const path = e.composedPath();
        const first = path.find((n): n is Element => n instanceof Element && !n.hasAttribute('data-tr-overlay'));
        return first ?? null;
      };
      const show = (el: Element) => {
        const r = el.getBoundingClientRect();
        overlay.style.display = 'block';
        overlay.style.left = `${r.left}px`;
        overlay.style.top = `${r.top}px`;
        overlay.style.width = `${r.width}px`;
        overlay.style.height = `${r.height}px`;
        const info = gen.describe(el);
        label.textContent = `${info.role ?? info.tag}${info.name ? ` „${info.name}”` : ''}`;
        label.style.display = 'block';
        label.style.left = `${Math.max(4, r.left)}px`;
        label.style.top = `${r.top > 28 ? r.top - 26 : r.bottom + 4}px`;
      };
      const block = (e: Event) => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const onMove = (e: MouseEvent) => {
        const el = elementAt(e);
        if (el && el !== current) {
          current = el;
          show(el);
        }
      };
      const onClick = (e: MouseEvent) => {
        block(e);
        const el = elementAt(e) ?? current;
        if (!el) return;
        const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el.value : null;
        const checked = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio') ? el.checked : null;
        finish({ key: keyOf(el), candidates: gen.candidates(el), info: gen.describe(el), value, checked });
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          block(e);
          finish(null);
        }
      };
      const blocked = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu'];
      const finish = (result: PickResult | null) => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKey, true);
        for (const type of blocked) window.removeEventListener(type, block, true);
        overlay.remove();
        label.remove();
        banner.remove();
        activePick = null;
        resolve(result);
      };
      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('click', onClick, true);
      window.addEventListener('keydown', onKey, true);
      for (const type of blocked) window.addEventListener(type, block, true);
      activePick = { finish };
    });
  };

  const api: RecorderGlobal = {
    version: 1,
    element: (key) => elementByKey.get(key) ?? null,
    candidates: (el) => gen.candidates(el),
    generator: gen,
    pick,
    cancelPick: () => activePick?.finish(null),
  };
  Object.defineProperty(window, cfg.globalName, { value: api, enumerable: false, configurable: true, writable: false });

  // ---------------------------------------------------------------- pomocnicze

  const TEXT_TYPES = new Set([
    'text', 'email', 'password', 'search', 'tel', 'url', 'number', 'date', 'datetime-local', 'month', 'time',
    'week', 'color', 'range', '',
  ]);

  const inputType = (el: Element): string => (el.getAttribute('type') ?? 'text').toLowerCase();

  const isTextEntry = (el: Element): boolean => {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) return TEXT_TYPES.has(inputType(el));
    return (el as HTMLElement).isContentEditable === true;
  };

  const editingHost = (el: Element): Element => {
    let current: Element = el;
    while (current.parentElement && (current.parentElement as HTMLElement).isContentEditable) {
      current = current.parentElement;
    }
    return current;
  };

  const SENSITIVE_NAME = /(pass|pwd|haslo|hasło|secret|token|pin\b|^pin|cvv|cvc|otp|totp|mfa|2fa|iban|card.?number)/i;
  const SENSITIVE_AUTOCOMPLETE = /(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/i;

  const isSensitive = (el: Element): boolean => {
    if (el instanceof HTMLInputElement && inputType(el) === 'password') return true;
    if (SENSITIVE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')) return true;
    const hints = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder')];
    return hints.some((h) => h !== null && SENSITIVE_NAME.test(h));
  };

  const secretNameFor = (el: Element): string => {
    const base = (el.getAttribute('name') || el.id || (inputType(el) === 'password' ? 'password' : 'secret'))
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toUpperCase();
    const name = /^[A-Z]/.test(base) ? base : `S_${base}`;
    return name.slice(0, 64) || 'SECRET';
  };

  const valueOf = (el: Element): string => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
    return (el as HTMLElement).innerText ?? el.textContent ?? '';
  };

  const realTarget = (event: Event): Element | null => {
    const path = event.composedPath();
    const first = path[0];
    if (first instanceof Element) return first;
    if (first instanceof Node) return first.parentElement;
    return null;
  };

  const INTERACTIVE = [
    'button', 'a[href]', 'input', 'select', 'textarea', 'summary', 'label', 'option',
    '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]', '[role=menuitem]',
    '[role=menuitemcheckbox]', '[role=menuitemradio]', '[role=option]', '[role=switch]', '[role=treeitem]',
    '[role=gridcell]', '[role=row]', '[onclick]',
  ].join(',');

  const isOverlay = (el: Element): boolean => el.closest('[data-tr-overlay]') !== null;

  const modifiers = (e: MouseEvent | KeyboardEvent): string[] => {
    const m: string[] = [];
    if (e.altKey) m.push('Alt');
    if (e.ctrlKey) m.push('Control');
    if (e.metaKey) m.push('Meta');
    if (e.shiftKey) m.push('Shift');
    return m;
  };

  const send = (el: Element | null, partial: Omit<InPageEvent, 'key' | 'info' | 'candidates' | 'at'>, withCandidates = true) => {
    const fn = w[cfg.bindingName];
    if (typeof fn !== 'function') return;
    const payload: InPageEvent = {
      ...partial,
      key: el ? keyOf(el) : null,
      info: el ? gen.describe(el) : null,
      candidates: el && withCandidates ? gen.candidates(el) : [],
      at: Date.now(),
    };
    try {
      const result = (fn as (p: InPageEvent) => unknown)(payload);
      if (result && typeof (result as Promise<unknown>).catch === 'function') (result as Promise<unknown>).catch(() => undefined);
    } catch {
      // binding niedostępny (np. w trakcie zamykania strony)
    }
  };

  /** Element, którego dotyczy kliknięcie z perspektywy testu (np. przycisk, nie <span> w nim). */
  const clickTarget = (raw: Element): Element => raw.closest(INTERACTIVE) ?? raw;

  /** Czy kliknięcie jest „techniczne” – jego efekt zapisze zdarzenie input/change. */
  const clickHandledElsewhere = (el: Element): boolean => {
    if (el instanceof HTMLInputElement) {
      const type = inputType(el);
      return type === 'checkbox' || type === 'radio' || type === 'file' || TEXT_TYPES.has(type);
    }
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el instanceof HTMLOptionElement) return true;
    if (el instanceof HTMLLabelElement && el.control) return true;
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
  };

  /** Ukryte checkboxy/radio (stylowane kontrolki) – celem jest widoczna etykieta. */
  const visibleCheckTarget = (input: HTMLInputElement): Element => {
    const rect = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    const usable = gen.isVisible(input) && rect.width >= 2 && rect.height >= 2 && Number(style.opacity) > 0.05;
    if (usable) return input;
    const label = input.labels?.[0];
    return label ?? input;
  };

  // ---------------------------------------------------------------- nasłuch

  const opts = { capture: true, passive: true } as const;

  // Enter w polu tekstowym wywołuje niejawne wysłanie formularza, a przeglądarka
  // generuje wtedy (zaufane!) kliknięcie domyślnego przycisku submit. Takiego
  // kliknięcia nie zapisujemy – odtworzenie naciśnięcia Enter wywoła je ponownie.
  let lastEnter: { at: number; form: HTMLFormElement | null } | null = null;
  const isImplicitSubmitClick = (e: MouseEvent, el: Element): boolean => {
    if (e.detail !== 0 || !lastEnter || performance.now() - lastEnter.at > 500) return false;
    const button = el as HTMLButtonElement | HTMLInputElement;
    return button.type === 'submit' && button.form !== null && button.form === lastEnter.form;
  };

  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || e.button !== 0) return;
      const raw = realTarget(e);
      if (!raw || isOverlay(raw)) return;
      const el = clickTarget(raw);
      if (clickHandledElsewhere(el)) return;
      if (isImplicitSubmitClick(e, el)) return;
      send(el, { kind: 'click', button: e.button, modifiers: modifiers(e) });
    },
    opts,
  );

  document.addEventListener(
    'dblclick',
    (e) => {
      if (!e.isTrusted) return;
      const raw = realTarget(e);
      if (!raw || isOverlay(raw)) return;
      const el = clickTarget(raw);
      if (clickHandledElsewhere(el)) return;
      send(el, { kind: 'dblclick', button: e.button, modifiers: modifiers(e) });
    },
    opts,
  );

  document.addEventListener(
    'input',
    (e) => {
      if (!e.isTrusted) return;
      const raw = realTarget(e);
      if (!raw || isOverlay(raw)) return;
      const el = (raw as HTMLElement).isContentEditable ? editingHost(raw) : raw;
      if (!isTextEntry(el)) return;
      if (isSensitive(el)) {
        send(el, { kind: 'input', sensitive: true, secretName: secretNameFor(el) });
      } else {
        send(el, { kind: 'input', value: valueOf(el) });
      }
    },
    opts,
  );

  document.addEventListener(
    'change',
    (e) => {
      if (!e.isTrusted) return;
      const el = realTarget(e);
      if (!el || isOverlay(el)) return;
      if (el instanceof HTMLSelectElement) {
        const options = Array.from(el.selectedOptions).map((o) => ({
          value: o.value,
          label: (o.label || o.text).replace(/\s+/g, ' ').trim(),
        }));
        send(el, { kind: 'select', options });
        return;
      }
      if (el instanceof HTMLInputElement) {
        const type = inputType(el);
        if (type === 'checkbox' || type === 'radio') {
          send(visibleCheckTarget(el), { kind: 'check', checked: el.checked });
          return;
        }
        if (type === 'file') {
          const selected = Array.from(el.files ?? []);
          if (selected.some((file) => file.size > 25 * 1024 * 1024) || selected.reduce((size, file) => size + file.size, 0) > 25 * 1024 * 1024) {
            send(el, { kind: 'upload', files: [], uploadError: 'Plik lub łączny rozmiar wybranych plików przekracza limit 25 MB.' });
            return;
          }
          void Promise.all(selected.map(async (file) => {
            const bytes = new Uint8Array(await file.arrayBuffer());
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return { name: file.name, mimeType: file.type || 'application/octet-stream', data: btoa(binary) };
          })).then((files) => send(el, { kind: 'upload', files })).catch(() => send(el, { kind: 'upload', files: [], uploadError: 'Nie udało się odczytać wybranego pliku.' }));
          return;
        }
      }
      if (isTextEntry(el)) send(el, { kind: 'change' }, false);
    },
    opts,
  );

  document.addEventListener(
    'focusout',
    (e) => {
      if (!e.isTrusted) return;
      const el = realTarget(e);
      if (el && isTextEntry(el)) send((el as HTMLElement).isContentEditable ? editingHost(el) : el, { kind: 'blur' }, false);
    },
    opts,
  );

  document.addEventListener(
    'submit',
    (e) => {
      if (!e.isTrusted) return;
      send(null, { kind: 'submit' }, false);
    },
    opts,
  );

  const EDITING_SHORTCUTS = new Set(['a', 'c', 'v', 'x', 'z', 'y']);

  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || e.isComposing || e.repeat) return;
      const el = realTarget(e);
      if (el && isOverlay(el)) return;
      const textEntry = el !== null && isTextEntry(el);
      if (e.key === 'Enter' && !e.shiftKey && textEntry && !(el instanceof HTMLTextAreaElement) && !(el as HTMLElement).isContentEditable) {
        lastEnter = { at: performance.now(), form: (el as HTMLInputElement).form ?? null };
        send(el, { kind: 'press', pressKey: 'Enter' });
        return;
      }
      if (e.key === 'Escape') {
        send(textEntry ? el : null, { kind: 'press', pressKey: 'Escape' }, textEntry);
        return;
      }
      // skróty klawiaturowe aplikacji (np. Ctrl+S), bez skrótów edycji tekstu
      const hasCommandModifier = e.ctrlKey || e.metaKey || e.altKey;
      if (hasCommandModifier && e.key.length === 1 && !(textEntry && EDITING_SHORTCUTS.has(e.key.toLowerCase()))) {
        const combo = [...modifiers(e), e.key.length === 1 ? e.key.toUpperCase() : e.key].join('+');
        send(null, { kind: 'press', pressKey: combo }, false);
      }
    },
    opts,
  );
}
