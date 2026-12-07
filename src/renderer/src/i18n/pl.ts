import type { BrowserState, ConfigSource, SessionState } from '../../../shared/types';

export const pl = {
  appName: 'Test Recorder',
  browser: {
    urlPlaceholder: 'Wpisz adres, np. https://test.example.com',
    go: 'Przejdź',
    statusCard: 'Stan przeglądarki',
    none: '—',
    states: {
      stopped: 'Zatrzymana',
      launching: 'Uruchamianie…',
      running: 'Działa',
      closing: 'Zamykanie…',
      error: 'Błąd',
    } satisfies Record<BrowserState, string>,
    loginHint:
      'Zaloguj się do testowanego systemu ręcznie w przeglądarce aplikacji. Sesja zostanie zachowana po ponownym uruchomieniu aplikacji.',
  },
  recorder: {
    card: 'Nagrywanie',
    states: { idle: 'Zatrzymane', recording: 'Nagrywanie', paused: 'Wstrzymane' },
    empty: 'Brak kroków. Naciśnij ● (Nagrywaj) i wykonuj operacje w przeglądarce – zostaną zapisane jako kroki testu.',
    hint: 'Nagrywane są kliknięcia, wpisywany tekst (jako jedna wartość końcowa), wybory z list, zaznaczenia, załączniki i nawigacja z paska adresu. Hasła nie są zapisywane.',
    baseUrl: 'Adres bazowy',
    steps: 'Kroki',
  },
  session: {
    card: 'Sesja',
    check: 'Sprawdź sesję',
    clear: 'Wyczyść dane przeglądarki…',
    cleared: 'Dane przeglądarki (cookies, localStorage, pamięć podręczna) zostały wyczyszczone.',
    notChecked: 'Nie sprawdzono',
    domain: 'Domena',
    cookies: 'Cookies',
    checkedAt: 'Sprawdzono',
    states: {
      active: 'Prawdopodobnie zalogowano',
      none: 'Brak sesji',
      browserStopped: 'Przeglądarka nie działa',
      noPage: 'Brak otwartej strony',
    } satisfies Record<SessionState, string>,
    explain:
      'Sprawdzenie wykrywa cookies dla domeny aktywnej strony. Obecność cookies nie gwarantuje, że serwer nadal uznaje sesję za ważną.',
  },
  settings: {
    title: 'Ustawienia',
    subtitle: 'Konfiguracja aplikacji na tym komputerze.',
    configDir: 'Katalog konfiguracji',
    configDirHelp:
      'Przechowuje profil przeglądarki (sesję), bazę scenariuszy, raporty i logi. Zmiana działa po ponownym uruchomieniu aplikacji; dane nie są przenoszone automatycznie.',
    current: 'Bieżący katalog',
    source: 'Źródło',
    defaultDir: 'Katalog domyślny',
    sources: {
      cli: 'parametr --config-dir',
      env: 'zmienna E2E_TEST_REC_CONFIG_DIR',
      user: 'wybór użytkownika',
      default: 'domyślny',
    } satisfies Record<ConfigSource, string>,
    choose: 'Zmień katalog…',
    reset: 'Przywróć domyślny',
    pending: 'Po ponownym uruchomieniu aplikacja użyje katalogu:',
    relaunch: 'Uruchom ponownie teraz',
    overrideWarning:
      'Katalog jest wymuszony parametrem uruchomienia lub zmienną środowiskową – wybór z ustawień zostanie użyty dopiero, gdy wymuszenie zostanie usunięte.',
    paths: 'Ścieżki danych',
    profilePath: 'Profil przeglądarki',
    databasePath: 'Baza danych',
    reportsPath: 'Raporty',
  },
  common: {
    error: 'Błąd',
  },
} as const;
