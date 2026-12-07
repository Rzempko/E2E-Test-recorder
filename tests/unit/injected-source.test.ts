import { describe, expect, it } from 'vitest';
import { injectedSource } from '../../src/engine/injected/injectedSource';

describe('Kod wstrzykiwany do strony', () => {
  const source = injectedSource();

  it('jest poprawnym JavaScriptem', () => {
    expect(() => new Function(source)).not.toThrow();
  });

  it('nie odwołuje się do modułów ani helperów bundlera', () => {
    expect(source).not.toMatch(/\brequire\(|__vite|__name\(|import\(|\bexports\b/);
  });

  it('zawiera konfigurację bindingu', () => {
    expect(source).toContain('"bindingName":"__trRecorderEvent"');
  });
});
