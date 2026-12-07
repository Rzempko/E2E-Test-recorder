import { AppError } from './errors';

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const LOCAL_HOST_RE = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|(\d{1,3}\.){3}\d{1,3})(:\d+)?([/?#]|$)/i;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Normalizuje adres wpisany przez użytkownika w pasku adresu.
 *
 * - brak schematu: `http://` dla localhost i adresów IP, `https://` dla reszty,
 * - dozwolone wyłącznie http/https (bez file:, javascript:, data: itp.).
 */
export function normalizeUserUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new AppError('INVALID_URL', 'Podaj adres URL.');
  }

  let candidate = trimmed;
  if (!SCHEME_RE.test(trimmed)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed) && !LOCAL_HOST_RE.test(trimmed)) {
      // np. "javascript:alert(1)", "mailto:x" – schemat bez "//"
      throw new AppError('INVALID_URL', `Nieobsługiwany adres: ${trimmed}. Dozwolone są tylko adresy http i https.`);
    }
    candidate = `${LOCAL_HOST_RE.test(trimmed) ? 'http' : 'https'}://${trimmed}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new AppError('INVALID_URL', `Niepoprawny adres URL: ${trimmed}`);
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new AppError(
      'INVALID_URL',
      `Nieobsługiwany protokół „${url.protocol}”. Dozwolone są tylko adresy http i https.`,
    );
  }
  if (url.hostname.length === 0) {
    throw new AppError('INVALID_URL', `Niepoprawny adres URL: ${trimmed}`);
  }
  return url.toString();
}
