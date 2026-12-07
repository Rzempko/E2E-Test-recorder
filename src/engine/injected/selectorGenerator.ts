import type { Locator } from '../../shared/scenario.schema';

/**
 * KOD WYKONYWANY W PRZEGLĄDARCE.
 *
 * Funkcja musi być samowystarczalna: bez importów wartości, bez odwołań do
 * zmiennych spoza jej ciała. Jest wstrzykiwana do strony jako tekst
 * (Function.prototype.toString) – patrz injectedSource.ts.
 *
 * Generuje kandydatów na selektor w kolejności preferencji:
 *   testId → rola+nazwa → label → placeholder → tekst → stabilny atrybut → CSS → XPath
 * i dla każdego liczy (przybliżoną) liczbę dopasowań w dokumencie.
 * Ostateczną weryfikację unikalności wykonuje Node przy użyciu Playwrighta.
 */

export interface InPageCandidate {
  locator: Locator;
  /** Liczba dopasowań w stronie (przybliżenie semantyki Playwrighta). */
  count: number;
}

export interface ElementInfo {
  tag: string;
  role: string | null;
  name: string;
  inputType: string | null;
  text: string;
}

export interface SelectorGenerator {
  candidates(el: Element): InPageCandidate[];
  describe(el: Element): ElementInfo;
  role(el: Element): string | null;
  accessibleName(el: Element): string;
  isVisible(el: Element): boolean;
}

export function createSelectorGenerator(options: { testIdAttribute: string }): SelectorGenerator {
  const TEST_ID = options.testIdAttribute;
  const MAX_TEXT = 80;

  const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

  const cssString = (value: string): string =>
    `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ')}"`;

  const isVisible = (el: Element): boolean => {
    const anyEl = el as Element & { checkVisibility?: (o?: object) => boolean };
    if (typeof anyEl.checkVisibility === 'function') {
      return anyEl.checkVisibility({ visibilityProperty: true, opacityProperty: false });
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  };

  const rootOf = (el: Element): Document | ShadowRoot => {
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root : document;
  };

  // ------------------------------------------------------------------ role

  const TEXT_INPUT_TYPES = ['text', 'email', 'tel', 'url', ''];

  const implicitRole = (el: Element): string | null => {
    const tag = el.tagName.toLowerCase();
    switch (tag) {
      case 'button':
        return 'button';
      case 'a':
      case 'area':
        return el.hasAttribute('href') ? 'link' : null;
      case 'input': {
        const type = (el.getAttribute('type') ?? 'text').toLowerCase();
        if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'range') return 'slider';
        if (type === 'number') return 'spinbutton';
        if (type === 'search') return el.hasAttribute('list') ? 'combobox' : 'searchbox';
        if (TEXT_INPUT_TYPES.includes(type)) return el.hasAttribute('list') ? 'combobox' : 'textbox';
        return null;
      }
      case 'select': {
        const s = el as HTMLSelectElement;
        return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
      }
      case 'textarea':
        return 'textbox';
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return 'heading';
      case 'img':
        return el.getAttribute('alt') === '' ? 'presentation' : 'img';
      case 'option':
        return 'option';
      case 'li':
        return 'listitem';
      case 'ul':
      case 'ol':
        return 'list';
      case 'nav':
        return 'navigation';
      case 'table':
        return 'table';
      case 'tr':
        return 'row';
      case 'td':
        return 'cell';
      case 'th':
        return 'columnheader';
      case 'dialog':
        return 'dialog';
      case 'main':
        return 'main';
      case 'progress':
        return 'progressbar';
      default:
        return null;
    }
  };

  const role = (el: Element): string | null => {
    const explicit = norm(el.getAttribute('role')).split(' ')[0];
    if (explicit) return explicit;
    return implicitRole(el);
  };

  const ROLE_SELECTORS: Record<string, string> = {
    button: 'button,input[type=button],input[type=submit],input[type=reset],input[type=image]',
    link: 'a[href],area[href]',
    checkbox: 'input[type=checkbox]',
    radio: 'input[type=radio]',
    textbox: 'input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=url],textarea',
    searchbox: 'input[type=search]',
    spinbutton: 'input[type=number]',
    slider: 'input[type=range]',
    combobox: 'select,input[list]',
    listbox: 'select[multiple],select[size]',
    heading: 'h1,h2,h3,h4,h5,h6',
    img: 'img',
    option: 'option',
    cell: 'td',
    columnheader: 'th',
    row: 'tr',
    dialog: 'dialog',
  };

  /** Role, dla których selektor rola+nazwa ma sens (elementy interaktywne i nagłówki). */
  const ROLE_OK = new Set([
    'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'tab',
    'menuitem', 'menuitemcheckbox', 'menuitemradio', 'heading', 'cell', 'gridcell', 'columnheader', 'rowheader',
    'switch', 'slider', 'spinbutton', 'treeitem', 'img', 'dialog', 'alert', 'alertdialog',
  ]);

  const NAME_FROM_CONTENT = new Set([
    'button', 'link', 'heading', 'option', 'cell', 'gridcell', 'columnheader', 'rowheader', 'tab', 'menuitem',
    'menuitemcheckbox', 'menuitemradio', 'treeitem', 'checkbox', 'radio', 'switch', 'tooltip',
  ]);

  const isFormControl = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'select' || tag === 'textarea') return true;
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'image', 'hidden'].includes(type);
    }
    return false;
  };

  /** Tekst etykiet <label> powiązanych z kontrolką, bez tekstu zagnieżdżonych kontrolek. */
  const labelText = (el: Element): string => {
    const labels = (el as HTMLInputElement).labels;
    if (!labels || labels.length === 0) return '';
    const parts: string[] = [];
    for (const label of Array.from(labels)) {
      const clone = label.cloneNode(true) as Element;
      for (const nested of Array.from(clone.querySelectorAll('input,select,textarea,button'))) nested.remove();
      const t = norm(clone.textContent);
      if (t) parts.push(t);
    }
    return parts.join(' ');
  };

  const textOf = (el: Element): string => {
    const html = el as HTMLElement;
    return norm(typeof html.innerText === 'string' ? html.innerText : el.textContent);
  };

  const accessibleName = (el: Element): string => {
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const root = rootOf(el);
      const text = labelledBy
        .split(/\s+/)
        .map((id) => (root as Document).getElementById?.(id) ?? document.getElementById(id))
        .filter((x): x is HTMLElement => x !== null)
        .map((x) => norm(x.textContent))
        .join(' ');
      if (norm(text)) return norm(text);
    }
    const ariaLabel = norm(el.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;

    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (['button', 'submit', 'reset'].includes(type)) {
        const v = norm((el as HTMLInputElement).value);
        if (v) return v;
        return type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '';
      }
      if (type === 'image') return norm(el.getAttribute('alt')) || norm(el.getAttribute('title'));
    }
    if (isFormControl(el)) {
      const lt = labelText(el);
      if (lt) return lt;
      const title = norm(el.getAttribute('title'));
      if (title) return title;
      return norm(el.getAttribute('placeholder'));
    }
    if (tag === 'img') return norm(el.getAttribute('alt')) || norm(el.getAttribute('title'));
    const r = role(el);
    if (r && NAME_FROM_CONTENT.has(r)) {
      const t = textOf(el);
      if (t) return t;
    }
    return norm(el.getAttribute('title'));
  };

  // ------------------------------------------------------------------ liczenie dopasowań

  const countCss = (selector: string, root: Document | ShadowRoot): number => {
    try {
      return root.querySelectorAll(selector).length;
    } catch {
      return -1;
    }
  };

  const countRole = (r: string, name: string, root: Document | ShadowRoot): number => {
    const implicit = ROLE_SELECTORS[r];
    const selector = implicit ? `${implicit},[role~="${r}"]` : `[role~="${r}"]`;
    let count = 0;
    for (const candidate of Array.from(root.querySelectorAll(selector))) {
      if (role(candidate) !== r) continue;
      if (!isVisible(candidate)) continue;
      if (accessibleName(candidate) === name) count++;
    }
    return count;
  };

  const countLabel = (text: string, root: Document | ShadowRoot): number => {
    let count = 0;
    for (const candidate of Array.from(root.querySelectorAll('input,select,textarea,[aria-label],[aria-labelledby]'))) {
      const own = isFormControl(candidate) ? labelText(candidate) : '';
      if (own === text || norm(candidate.getAttribute('aria-label')) === text) count++;
    }
    return count;
  };

  const countText = (text: string, root: Document | ShadowRoot): number => {
    let count = 0;
    const scope = root instanceof Document ? root.body : root;
    if (!scope) return -1;
    for (const candidate of Array.from(scope.querySelectorAll('*'))) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(candidate.tagName)) continue;
      if (norm(candidate.textContent) !== text) continue;
      // Playwright wybiera najmniejszy element zawierający tekst
      const childMatches = Array.from(candidate.children).some((c) => norm(c.textContent) === text);
      if (!childMatches && isVisible(candidate)) count++;
    }
    return count;
  };

  // ------------------------------------------------------------------ stabilność

  const DYNAMIC_ID = [
    /\d{3,}/, /^[:]/, /^[0-9]/, /[0-9a-f]{8}-[0-9a-f]{4}/i,
    /^(ember|ext-|gen|yui|ui-id-|mui-|rc[-_]|radix-|headlessui-|react-|downshift-|select2-|jqxWidget)/i,
  ];
  const stableId = (id: string): boolean => id.length > 0 && id.length <= 60 && !DYNAMIC_ID.some((re) => re.test(id));

  const DYNAMIC_CLASS = [
    /^(css|sc|jsx|emotion|svelte|styled)-/i,
    /\d{3,}/,
    /^(active|focus|focused|hover|selected|open|opened|disabled|checked|show|in|collapsed|expanded)$/i,
    /^(is|has|ng|ng-|v-)-/i,
    /[_-][A-Za-z0-9]*\d[A-Za-z0-9]{3,}$/,
  ];
  const stableClasses = (el: Element): string[] =>
    Array.from(el.classList).filter((c) => c.length <= 40 && !DYNAMIC_CLASS.some((re) => re.test(c)));

  // ------------------------------------------------------------------ CSS / XPath

  const cssPath = (el: Element): string => {
    const root = rootOf(el);
    const parts: string[] = [];
    let current: Element | null = el;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.documentElement) {
      const tid = current.getAttribute(TEST_ID);
      if (tid) {
        parts.unshift(`[${TEST_ID}=${cssString(tid)}]`);
        if (countCss(parts.join(' > '), root) === 1) break;
      } else if (current.id && stableId(current.id)) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        if (countCss(parts.join(' > '), root) === 1) break;
      } else {
        const tag = current.tagName.toLowerCase();
        let part = tag + stableClasses(current).slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('');
        const parent: Element | null = current.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((c) => c.tagName === current!.tagName);
          const sameSelector = Array.from(parent.children).filter((c) => {
            try {
              return c.matches(part);
            } catch {
              return false;
            }
          });
          if (sameSelector.length > 1) part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
        }
        parts.unshift(part);
      }
      const selector = parts.join(' > ');
      if (countCss(selector, root) === 1) return selector;
      current = current.parentElement;
    }
    return parts.join(' > ');
  };

  const xpathOf = (el: Element): string => {
    const segments: string[] = [];
    let current: Element | null = el;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      const tag = current.tagName.toLowerCase();
      const parent: Element | null = current.parentElement;
      if (!parent) {
        segments.unshift(tag);
        break;
      }
      const same = Array.from(parent.children).filter((c) => c.tagName === current!.tagName);
      segments.unshift(same.length > 1 ? `${tag}[${same.indexOf(current) + 1}]` : tag);
      current = parent;
    }
    return `/${segments.join('/')}`;
  };

  // ------------------------------------------------------------------ kandydaci

  const ATTRIBUTE_CANDIDATES = ['data-test', 'data-test-id', 'data-qa', 'data-cy', 'name', 'id', 'aria-label', 'title', 'alt', 'href'];

  const candidates = (el: Element): InPageCandidate[] => {
    const root = rootOf(el);
    const out: InPageCandidate[] = [];
    const seen = new Set<string>();
    const push = (locator: Locator, count: number) => {
      const key = JSON.stringify(locator);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ locator, count });
    };

    // 1. data-testid
    const tid = el.getAttribute(TEST_ID);
    if (tid) push({ strategy: 'testId', value: tid }, countCss(`[${TEST_ID}=${cssString(tid)}]`, root));

    // 2. rola + nazwa dostępna
    const r = role(el);
    const name = accessibleName(el);
    if (r && ROLE_OK.has(r) && name && name.length <= 100) {
      push({ strategy: 'role', role: r as never, name, exact: true }, countRole(r, name, root));
    }

    // 3. etykieta
    if (isFormControl(el)) {
      const lt = labelText(el) || norm(el.getAttribute('aria-label'));
      if (lt && lt.length <= 100) push({ strategy: 'label', value: lt, exact: true }, countLabel(lt, root));
    }

    // 4. placeholder
    const placeholder = norm(el.getAttribute('placeholder'));
    if (placeholder) {
      push(
        { strategy: 'placeholder', value: placeholder, exact: true },
        countCss(`[placeholder=${cssString(el.getAttribute('placeholder') ?? '')}]`, root),
      );
    }

    // 5. tekst (dla elementów nie będących polami formularza)
    if (!isFormControl(el)) {
      const text = textOf(el);
      if (text && text.length <= MAX_TEXT) push({ strategy: 'text', value: text, exact: true }, countText(text, root));
    }

    // 6. stabilne atrybuty
    for (const attr of ATTRIBUTE_CANDIDATES) {
      const value = el.getAttribute(attr);
      if (value === null || value === '' || value.length > 200) continue;
      if (attr === 'id' && !stableId(value)) continue;
      if (attr === 'href' && (value.startsWith('javascript:') || value === '#')) continue;
      push({ strategy: 'attribute', name: attr, value }, countCss(`[${attr}=${cssString(value)}]`, root));
    }

    // 7. CSS
    const css = cssPath(el);
    if (css) push({ strategy: 'css', value: css }, countCss(css, root));

    // 8. XPath (pozycyjny – ostateczność; nie przechodzi przez shadow DOM)
    if (root === document) push({ strategy: 'xpath', value: xpathOf(el) }, 1);

    return out;
  };

  const describe = (el: Element): ElementInfo => ({
    tag: el.tagName.toLowerCase(),
    role: role(el),
    name: accessibleName(el).slice(0, 200),
    inputType: el.tagName === 'INPUT' ? (el.getAttribute('type') ?? 'text').toLowerCase() : null,
    text: textOf(el).slice(0, 200),
  });

  return { candidates, describe, role, accessibleName, isVisible };
}
