import type { ElementHandle, Frame, FrameLocator, Locator as PwLocator, Page } from 'playwright';
import type { Locator, Target } from '../shared/scenario.schema';
import type { StepWarning } from '../shared/recording';
import type { ElementRef } from './EventCollector';
import { RECORDER_GLOBAL } from './injected/injectedSource';
import type { InPageCandidate } from './injected/selectorGenerator';

/**
 * Tłumaczenie lokatorów DSL na lokatory Playwrighta oraz wybór
 * selektora podczas nagrywania.
 *
 * Kandydaci generowani są w stronie (heurystyki), ale o wyborze decyduje
 * weryfikacja semantyką Playwrighta: lokator musi wskazywać DOKŁADNIE
 * ten element, który kliknął użytkownik. Dzięki temu nagrany selektor
 * działa przy odtwarzaniu.
 */

export type LocatorScope = Page | Frame | FrameLocator;

function cssString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ')}"`;
}

export function buildLocator(scope: LocatorScope, locator: Locator): PwLocator {
  switch (locator.strategy) {
    case 'testId':
      return scope.getByTestId(locator.value);
    case 'role':
      return scope.getByRole(
        locator.role,
        locator.name !== undefined ? { name: locator.name, exact: locator.exact ?? true } : {},
      );
    case 'label':
      return scope.getByLabel(locator.value, { exact: locator.exact ?? true });
    case 'placeholder':
      return scope.getByPlaceholder(locator.value, { exact: locator.exact ?? true });
    case 'text':
      return scope.getByText(locator.value, { exact: locator.exact ?? true });
    case 'attribute':
      return scope.locator(`css=[${locator.name}=${cssString(locator.value)}]`);
    case 'css':
      // prefiks „css=” – wartość nie może zostać zinterpretowana jako inny silnik (xpath=, text=…)
      return scope.locator(`css=${locator.value}`);
    case 'xpath':
      return scope.locator(`xpath=${locator.value}`);
  }
}

/** Zakres ramek (iframe) dla celu. */
export function frameScope(page: Page, frames: Locator[] | undefined): LocatorScope {
  let scope: LocatorScope = page;
  for (const frameLocator of frames ?? []) {
    scope = buildLocator(scope, frameLocator).contentFrame();
  }
  return scope;
}

/** Lokator Playwrighta dla celu (bez alternatyw). */
export function targetLocator(page: Page, target: Target, primary: Locator = target): PwLocator {
  const scope = frameScope(page, target.frame);
  const locator = buildLocator(scope, primary);
  return target.nth !== undefined ? locator.nth(target.nth) : locator;
}

export function stripTargetExtras(target: Target): Locator {
  const { alternatives: _a, frame: _f, nth: _n, ...locator } = target;
  return locator as Locator;
}

export function describeLocator(locator: Locator): string {
  switch (locator.strategy) {
    case 'testId':
      return `data-testid=${JSON.stringify(locator.value)}`;
    case 'role':
      return locator.name !== undefined ? `rola ${locator.role} „${locator.name}”` : `rola ${locator.role}`;
    case 'label':
      return `etykieta „${locator.value}”`;
    case 'placeholder':
      return `placeholder „${locator.value}”`;
    case 'text':
      return `tekst „${locator.value}”`;
    case 'attribute':
      return `[${locator.name}="${locator.value}"]`;
    case 'css':
      return `CSS ${locator.value}`;
    case 'xpath':
      return `XPath ${locator.value}`;
  }
}

const WEAK: ReadonlySet<Locator['strategy']> = new Set(['css', 'xpath']);

export interface TargetResolution {
  target: Target;
  warnings: StepWarning[];
}

const MAX_VERIFIED = 4;
const MAX_CHECKED = 10;

export class SelectorEngine {
  /** Uchwyt elementu z rejestru rejestratora w stronie (null, jeśli element już nie istnieje). */
  async elementHandle(ref: ElementRef): Promise<ElementHandle<Element> | null> {
    try {
      const handle = await ref.frame.evaluateHandle(
        ({ key, g }) => {
          const api = (window as unknown as Record<string, { element(k: number): Element | null } | undefined>)[g];
          const el = api?.element(key) ?? null;
          return el && el.isConnected ? el : null;
        },
        { key: ref.key, g: RECORDER_GLOBAL },
      );
      const element = handle.asElement();
      if (!element) {
        await handle.dispose();
        return null;
      }
      return element as ElementHandle<Element>;
    } catch {
      return null;
    }
  }

  /** Czy lokator w danej ramce wskazuje dokładnie ten jeden element. */
  async matchesExactly(frame: Frame, locator: Locator, element: ElementHandle<Element>): Promise<boolean> {
    return buildLocator(frame, locator).evaluateAll(
      (els, target) => els.length === 1 && els[0] === target,
      element,
    );
  }

  /** Ścieżka lokatorów iframe od strony głównej do ramki. */
  async framePath(frame: Frame): Promise<Locator[] | undefined> {
    const path: Locator[] = [];
    let current: Frame = frame;
    let parent = current.parentFrame();
    while (parent) {
      const frameElement = (await current.frameElement()) as ElementHandle<Element>;
      const candidates = await parent
        .evaluate(
          ({ el, g }) => {
            const api = (window as unknown as Record<string, { candidates(e: Element): unknown } | undefined>)[g];
            return (api?.candidates(el) ?? []) as InPageCandidate[];
          },
          { el: frameElement, g: RECORDER_GLOBAL },
        )
        .catch(() => [] as InPageCandidate[]);
      let chosen: Locator | undefined;
      for (const c of candidates.slice(0, MAX_CHECKED)) {
        if (await this.matchesExactly(parent, c.locator, frameElement).catch(() => false)) {
          chosen = c.locator;
          break;
        }
      }
      path.unshift(chosen ?? candidates.find((c) => c.count === 1)?.locator ?? { strategy: 'css', value: 'iframe' });
      await frameElement.dispose();
      current = parent;
      parent = current.parentFrame();
    }
    return path.length > 0 ? path : undefined;
  }

  /**
   * Wybiera selektor dla nagranego elementu:
   *  1. pierwszy kandydat (wg kolejności preferencji) zweryfikowany przez Playwright,
   *  2. kolejne zweryfikowane – jako alternatywy,
   *  3. gdy element zniknął przed weryfikacją – pierwszy unikalny wg sprawdzenia w stronie,
   *  4. gdy nic nie jest unikalne – najlepszy kandydat + indeks nth.
   */
  async resolveRecorded(ref: ElementRef | null, candidates: InPageCandidate[]): Promise<TargetResolution> {
    const warnings: StepWarning[] = [];
    const element = ref ? await this.elementHandle(ref) : null;
    let frames: Locator[] | undefined;

    if (ref && element) {
      try {
        frames = await this.framePath(ref.frame);
        const verified: Locator[] = [];
        let firstAmbiguous: Locator | undefined;
        for (const candidate of candidates.slice(0, MAX_CHECKED)) {
          const ok = await this.matchesExactly(ref.frame, candidate.locator, element);
          if (ok) verified.push(candidate.locator);
          else if (!firstAmbiguous) firstAmbiguous = candidate.locator;
          if (verified.length >= MAX_VERIFIED) break;
        }
        const [primary, ...alternatives] = verified;
        if (primary) {
          if (WEAK.has(primary.strategy)) {
            warnings.push({
              code: 'weakSelector',
              message: 'Element nie ma stabilnego identyfikatora – użyto selektora CSS/XPath, który może przestać działać po zmianie strony. Rozważ dodanie atrybutu data-testid.',
            });
          }
          return {
            target: { ...primary, ...(alternatives.length ? { alternatives } : {}), ...(frames ? { frame: frames } : {}) },
            warnings,
          };
        }
        if (firstAmbiguous) {
          const index = await buildLocator(ref.frame, firstAmbiguous).evaluateAll(
            (els, target) => (els as Element[]).indexOf(target),
            element,
          );
          if (index >= 0) {
            warnings.push({
              code: 'ambiguous',
              message: 'Nie znaleziono unikalnego selektora – element wskazano przez kolejność na stronie. Sprawdź krok i w razie potrzeby wskaż element ponownie.',
            });
            return { target: { ...firstAmbiguous, nth: index, ...(frames ? { frame: frames } : {}) }, warnings };
          }
        }
      } catch {
        // strona/ramka zniknęła w trakcie weryfikacji – przechodzimy do wyniku ze strony
      } finally {
        await element.dispose().catch(() => undefined);
      }
    }

    // Bez weryfikacji: wynik sprawdzenia unikalności w stronie
    const unique = candidates.filter((c) => c.count === 1);
    const best = unique[0] ?? candidates[0];
    if (!best) {
      throw new Error('Brak kandydatów na selektor elementu.');
    }
    warnings.push({
      code: 'unverified',
      message: 'Selektora nie udało się zweryfikować (element zniknął ze strony zbyt szybko). Sprawdź krok przy odtwarzaniu.',
    });
    if (WEAK.has(best.locator.strategy)) {
      warnings.push({
        code: 'weakSelector',
        message: 'Element nie ma stabilnego identyfikatora – użyto selektora CSS/XPath.',
      });
    }
    const alternatives = unique.slice(1, MAX_VERIFIED).map((c) => c.locator);
    if (ref && !frames && ref.frame.parentFrame()) {
      frames = await this.framePath(ref.frame).catch(() => undefined);
    }
    return {
      target: { ...best.locator, ...(alternatives.length ? { alternatives } : {}), ...(frames ? { frame: frames } : {}) },
      warnings,
    };
  }
}
