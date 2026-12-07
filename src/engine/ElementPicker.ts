import type { Frame, Page } from 'playwright';
import { AppError } from '../shared/errors';
import type { StepWarning } from '../shared/recording';
import type { Target } from '../shared/scenario.schema';
import { RECORDER_GLOBAL } from './injected/injectedSource';
import type { ElementInfo } from './injected/selectorGenerator';
import type { PickResult } from './injected/recorderScript';
import { targetLocator, type SelectorEngine } from './SelectorEngine';

export interface PickedElement {
  target: Target;
  warnings: StepWarning[];
  info: ElementInfo;
  /** Bieżąca wartość pola (dla asercji wartości). */
  value: string | null;
  checked: boolean | null;
}

type PickerApi = { pick(): Promise<PickResult | null>; cancelPick(): void };

/**
 * Tryb „Wskaż element”: użytkownik klika element w oknie przeglądarki,
 * a aplikacja zwraca zweryfikowany selektor (ta sama logika co przy nagrywaniu).
 */
export class ElementPicker {
  private active: { page: Page; cancelled: boolean } | null = null;

  constructor(private readonly selectors: SelectorEngine) {}

  isActive(): boolean {
    return this.active !== null;
  }

  async pick(page: Page): Promise<PickedElement> {
    if (this.active) await this.cancel();
    const session = { page, cancelled: false };
    this.active = session;
    await page.bringToFront().catch(() => undefined);
    try {
      const frames = page.frames();
      const attempts = frames.map((frame) =>
        frame
          .evaluate((g) => (window as unknown as Record<string, PickerApi | undefined>)[g]?.pick() ?? null, RECORDER_GLOBAL)
          .then((result) => ({ frame, result, ended: true }))
          .catch(() => ({ frame, result: null as PickResult | null, ended: false })),
      );
      const picked = await firstEnded(attempts);
      await this.cancelFrames(frames);
      if (session.cancelled || !picked?.result) {
        throw new AppError('PICKER_CANCELLED', 'Anulowano wskazywanie elementu.');
      }
      const { frame, result } = picked;
      const resolved = await this.selectors.resolveRecorded({ frame, key: result.key }, result.candidates);
      return { ...resolved, info: result.info, value: result.value, checked: result.checked };
    } finally {
      if (this.active === session) this.active = null;
    }
  }

  async cancel(): Promise<void> {
    const session = this.active;
    if (!session) return;
    session.cancelled = true;
    await this.cancelFrames(session.page.frames());
  }

  private async cancelFrames(frames: Frame[]): Promise<void> {
    await Promise.all(
      frames.map((f) =>
        f.evaluate((g) => (window as unknown as Record<string, PickerApi | undefined>)[g]?.cancelPick(), RECORDER_GLOBAL).catch(() => undefined),
      ),
    );
  }

  /** Liczba elementów pasujących do celu + podświetlenie ich w przeglądarce. */
  async test(page: Page, target: Target): Promise<{ count: number }> {
    const locator = targetLocator(page, target);
    const count = await locator.count();
    if (count > 0) {
      await page.bringToFront().catch(() => undefined);
      await locator.first().highlight().catch(() => undefined);
      await locator.first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
    }
    return { count };
  }
}

/**
 * Pierwsza ramka, w której wskazywanie się zakończyło (wybór lub Esc).
 * Ramki bez rejestratora (ended=false) są pomijane; gdy żadna się nie zakończy – null.
 */
function firstEnded<T extends { ended: boolean }>(promises: Promise<T>[]): Promise<T | null> {
  return new Promise((resolve) => {
    let pending = promises.length;
    if (pending === 0) resolve(null);
    for (const p of promises) {
      void p.then((value) => {
        if (value.ended) resolve(value);
        else if (--pending === 0) resolve(null);
      });
    }
  });
}
