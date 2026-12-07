import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/shared/errors';
import { normalizeUserUrl } from '../../src/shared/url';

describe('normalizeUserUrl', () => {
  it.each([
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['  http://intranet.local/x  ', 'http://intranet.local/x'],
    ['example.com', 'https://example.com/'],
    ['test.example.com/customers', 'https://test.example.com/customers'],
    ['localhost:3000/app', 'http://localhost:3000/app'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['192.168.1.20/crm', 'http://192.168.1.20/crm'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeUserUrl(input)).toBe(expected);
  });

  it.each(['', '   ', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'mailto:a@b.c', 'ftp://host/x', 'http://'])(
    'odrzuca %j',
    (input) => {
      expect(() => normalizeUserUrl(input)).toThrow(AppError);
      try {
        normalizeUserUrl(input);
      } catch (e) {
        expect((e as AppError).code).toBe('INVALID_URL');
      }
    },
  );
});
