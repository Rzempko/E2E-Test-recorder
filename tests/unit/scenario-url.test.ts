import { describe, expect, it } from 'vitest';
import { originOf, resolveScenarioUrl, toScenarioUrl } from '../../src/shared/scenarioUrl';

describe('adresy w scenariuszu', () => {
  it.each([
    ['https://crm.test/customers?a=1#x', 'https://crm.test', '/customers?a=1#x'],
    ['https://crm.test/app/customers', 'https://crm.test/app', '/customers'],
    ['https://crm.test/app', 'https://crm.test/app/', '/'],
    ['https://crm.test/application/x', 'https://crm.test/app', '/application/x'],
    ['https://sso.test/login', 'https://crm.test', 'https://sso.test/login'],
    ['http://crm.test/x', 'https://crm.test', 'http://crm.test/x'],
    ['https://crm.test/x', undefined, 'https://crm.test/x'],
  ])('toScenarioUrl(%s, %s) = %s', (url, base, expected) => {
    expect(toScenarioUrl(url, base)).toBe(expected);
  });

  it.each([
    ['/customers', 'https://test-02.example.com', 'https://test-02.example.com/customers'],
    ['/customers', 'https://host/app/', 'https://host/app/customers'],
    ['customers', 'https://host', 'https://host/customers'],
    ['https://sso.test/login', 'https://host', 'https://sso.test/login'],
  ])('resolveScenarioUrl(%s, %s) = %s', (url, base, expected) => {
    expect(resolveScenarioUrl(url, base)).toBe(expected);
  });

  it('adres względny bez środowiska → czytelny błąd', () => {
    expect(() => resolveScenarioUrl('/x', undefined)).toThrow(/adresu bazowego/);
  });

  it('round-trip: nagranie na A, odtworzenie na B', () => {
    const recorded = toScenarioUrl('https://test-01.example.com/crm/customers/new', 'https://test-01.example.com/crm');
    expect(resolveScenarioUrl(recorded, 'https://test-02.example.com/crm')).toBe('https://test-02.example.com/crm/customers/new');
  });

  it('originOf', () => {
    expect(originOf('https://a.b:8443/x')).toBe('https://a.b:8443');
    expect(originOf('about:blank')).toBeUndefined();
    expect(originOf('nonsense')).toBeUndefined();
  });
});
