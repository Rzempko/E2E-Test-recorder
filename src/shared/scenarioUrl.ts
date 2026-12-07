/**
 * Adresy w scenariuszu są względne wobec adresu bazowego środowiska, jeśli
 * to możliwe – dzięki temu scenariusz działa na innym serwerze testowym.
 */

/** Zamienia adres absolutny na zapis w scenariuszu. Inne originy (np. SSO) zostają absolutne. */
export function toScenarioUrl(absoluteUrl: string, baseUrl: string | undefined): string {
  if (!baseUrl) return absoluteUrl;
  let url: URL;
  let base: URL;
  try {
    url = new URL(absoluteUrl);
    base = new URL(baseUrl);
  } catch {
    return absoluteUrl;
  }
  if (url.origin !== base.origin) return absoluteUrl;
  const basePath = base.pathname.replace(/\/+$/, '');
  let path = url.pathname;
  if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) path = path.slice(basePath.length) || '/';
  return `${path}${url.search}${url.hash}`;
}

/** Zamienia adres ze scenariusza na absolutny dla danego środowiska. */
export function resolveScenarioUrl(scenarioUrl: string, baseUrl: string | undefined): string {
  if (/^https?:\/\//i.test(scenarioUrl)) return scenarioUrl;
  if (!baseUrl) {
    throw new Error(`Adres „${scenarioUrl}” jest względny, a nie ustawiono adresu bazowego środowiska.`);
  }
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${scenarioUrl.startsWith('/') ? '' : '/'}${scenarioUrl}`;
}

/** Origin (schemat+host+port) adresu – używany jako baseUrl. */
export function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : undefined;
  } catch {
    return undefined;
  }
}
