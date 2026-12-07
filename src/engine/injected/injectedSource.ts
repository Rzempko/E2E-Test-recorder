import { installRecorder, type InjectedConfig } from './recorderScript';
import { createSelectorGenerator } from './selectorGenerator';

export const RECORDER_BINDING = '__trRecorderEvent';
export const RECORDER_GLOBAL = '__trRecorder';
export const DEFAULT_TEST_ID_ATTRIBUTE = 'data-testid';

/**
 * Składa kod wstrzykiwany do każdej ramki każdej strony.
 * Obie funkcje są samowystarczalne, więc ich tekst źródłowy można bezpiecznie
 * osadzić w skrypcie strony.
 */
export function injectedSource(overrides: Partial<InjectedConfig> = {}): string {
  const config: InjectedConfig = {
    bindingName: RECORDER_BINDING,
    globalName: RECORDER_GLOBAL,
    testIdAttribute: DEFAULT_TEST_ID_ATTRIBUTE,
    ...overrides,
  };
  return `(() => {
  try {
    (${installRecorder.toString()})(${JSON.stringify(config)}, ${createSelectorGenerator.toString()});
  } catch (error) {
    console.warn('[test-recorder] nie udało się zainstalować rejestratora', error);
  }
})();`;
}
