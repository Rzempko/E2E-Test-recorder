# Desktop Test Recorder — architektura

Status: **stan zaimplementowany** (etapy 1–7). Ostatnia aktualizacja: 2026-12-06.

---

## 1. Kluczowe decyzje architektoniczne (ADR)

| # | Decyzja | Uzasadnienie | Konsekwencje |
|---|---------|--------------|--------------|
| ADR-1 *(zmieniona)* | Przeglądarka testowa jest **osadzona w oknie aplikacji**: każda karta to `WebContentsView` (partycja `persist:browser`) umieszczony w środkowym obszarze okna. Playwright steruje nią przez **CDP** (`chromium.connectOverCDP`) na porcie pętli zwrotnej (`--remote-debugging-port`, adres `127.0.0.1`, port z `DevToolsActivePort`). Pierwotna wersja (osobne okno Chromium z Playwrighta) została zastąpiona na życzenie użytkownika: typowy układ aplikacji desktopowej – sterowanie u góry, panel scenariuszy po lewej, przeglądarka pośrodku. | Jedno okno, jeden silnik (Chromium Electrona) do nagrywania i odtwarzania; brak osobnego Chromium w instalatorze (~150 MB mniej). Pełne API Playwright (lokatory, auto-wait, `exposeBinding`, `addInitScript`) działa przez CDP. | Mapowanie karta ↔ `Page` po `targetId` CDP; strona panelu jest wykluczona z nagrywania (`isTestPage`). Natywny widok jest rysowany **nad** HTML-em panelu, więc przy oknach dialogowych (także Raporty i Ustawienia, które otwierają się w oknie nad obszarem roboczym) i przeciąganiu dzielnika widok przeglądarki jest chowany (`hooks/overlay.ts`). Okna otwierane przez stronę (`window.open`, `target=_blank`) stają się nowymi kartami (`setWindowOpenHandler` → `createWindow`). **Bezpieczeństwo:** port CDP na `127.0.0.1` jest osiągalny dla innych procesów tego samego komputera (tak jak w każdym narzędziu opartym o CDP). Port jest losowy (0), nasłuch tylko na pętli zwrotnej; w środowiskach wieloużytkownikowych należy to uwzględnić. |
| ADR-2 *(zmieniona)* | **Jeden trwały profil**: sesja Electrona `persist:browser` w `<config>/electron`. Nagrywanie i odtwarzanie używają tej samej sesji. Ciasteczka sesyjne (bez daty ważności), których Chromium nie zapisuje między uruchomieniami, są zachowywane jako migawka `session-cookies.json` (zaszyfrowana kluczem lokalnym, jak sekrety) i odtwarzane przy starcie. | Zalogowany użytkownik przetrwa restart; brak logowania przed odtworzeniem. | `userData`/`sessionData` Electrona wskazują na katalog konfiguracji, więc blokada pojedynczej instancji działa **per katalog konfiguracji** (dwie instancje z różnymi `--config-dir` mogą działać równolegle). Nagrywanie i odtwarzanie wykluczają się (blokada w UI i w RunService). |
| ADR-3 | **Warstwy bez Electrona**: `engine/`, `import-export/`, `storage/`, `shared/` nie importują `electron`. Przeglądarka jest abstrakcją `BrowserHost` (implementacje: `EmbeddedBrowser` w aplikacji, `BrowserManager` – Playwright headless – w testach integracyjnych). | Logikę testujemy w czystym Node bez UI. | `AppServices` przyjmuje fabrykę `browser` i `sessionStorage` (cookies Electrona); domyślnie BrowserManager. |
| ADR-4 | Recorder działa **w stronie**: skrypt wstrzykiwany przez `page.addInitScript` (wszystkie ramki, przeżywa nawigacje) wysyła zdarzenia przez `page.exposeBinding`. Podpinany per karta (filtr stron testowych). | Niezawodne przechwycenie zdarzeń DOM z kontekstem elementu. | Kod in-page (`engine/injected/`) budowany do IIFE. |
| ADR-5 | Selektory generowane **in-page** (testId → rola+nazwa → label → placeholder → tekst → atrybut → CSS → XPath), unikalność sprawdzana in-page. Selektory zapasowe zapisywane jako `alternatives`. | Playwright nie ma publicznego generatora selektorów. | Rzadkie różnice roli/nazwy – ostrzeżenie i tryb „Wskaż element”. |
| ADR-6 *(zmieniona)* | **Projekt jako plik** `.trproj` (JSON: `format`, `version`, `id`, `name`, `scenarios[]`), zapisywany w całości i atomowo (plik tymczasowy + `rename`). Lokalne dane – środowiska, sekrety, przebiegi, lista ostatnich projektów, przypisanie środowiska do projektu (`project_environment`) – zostają w SQLite. Pierwotnie scenariusze były wierszami w SQLite; zmienione na życzenie użytkownika („praca na projektach jak w IDE”). | Projekt można przenieść, wersjonować w git i otworzyć dwuklikiem; edycja w pamięci (renderer) daje cofanie/ponawianie i jeden spójny zapis. | Import trafia do projektu w pamięci (`ProjectImporter` – ta sama logika i walidacja co `ImportService`, bez bazy); dopiero zapis projektu utrwala zmiany. Scenariusze z bazy poprzedniej wersji są przenoszone do nowego, niezapisanego projektu. Odtwarzanie przyjmuje szkic scenariusza (walidowany w main), więc niezapisane zmiany można od razu sprawdzić. |
| ADR-7 *(zmieniona)* | SQLite przez wbudowany **`node:sqlite`** (Node 22 / Electron 45), bez modułów natywnych. | Brak przebudowy pod ABI Electrona, prostszy build na Windows i macOS. | API oznaczone jako eksperymentalne (ostrzeżenie w testach); dostęp za warstwą repozytoriów. |
| ADR-8 | Archiwa: odczyt **yauzl** z limitami, zapis **yazl**. Importowane archiwa **nigdy nie są rozpakowywane na dysk**. | ZIP Slip wykluczony u źródła; strumieniowe liczenie bajtów chroni przed bombą. | Nazwy wpisów i tak walidowane (obrona w głąb). |
| ADR-9 | **Lokalne środowiska** (nazwa, baseUrl, katalog plików) nigdy nie są eksportowane; scenariusz przechowuje URL-e względne. Bez przypisanego środowiska odtwarzanie używa adresu z nagrania (z ostrzeżeniem w edytorze). | Ten sam scenariusz działa na różnych serwerach testowych. | Środowisko o pasującym `baseUrl` jest przypisywane automatycznie przy zapisie nagrania. |
| ADR-10 | **Sekrety** nigdy nie trafiają do scenariusza: pola haseł i wrażliwe nagrywane jako `{ "secret": "NAZWA" }`, wartości w tabeli `secrets` bazy SQLite, zaszyfrowane AES-256-GCM kluczem losowym z `<config>/secret.key` (0600). **Bez pęku kluczy systemu** (na życzenie użytkownika – macOS wielokrotnie pytał o dostęp, bo podpis ad-hoc zmienia się z każdą wersją); Chromium działa z `--use-mock-keychain`. Skrót (hash) jest niemożliwy: Runner musi wpisać hasło jawnie. | Bezpieczeństwo i przenośność, brak systemowych monitów. | Ochrona przed przypadkowym ujawnieniem (podgląd/kopia bazy bez klucza), nie przed osobą z dostępem do całego katalogu konfiguracji. Na komputerze B trzeba ustawić wartości (UI pokazuje brakujące; Runner blokuje start). |
| ADR-11 | Build: **electron-vite**, **electron-builder**, **Vitest** (projekty unit / integration / e2e / packaged). | Standardowy stack. | Wersje: Electron 45, React 19, TypeScript 7, Zod 4, Playwright 1.65. |
| ADR-12 | Playwright w **procesie main**. | API asynchroniczne, bez dodatkowej warstwy IPC. | Ewentualne przeniesienie do utilityProcess jest lokalne. |
| ADR-13 | **Natywne menu aplikacji i menu kontekstowe** (`AppMenu.ts`, `Menu.popup`) zamiast menu w HTML. Renderer wysyła stan (`app:menuState`: zmiany, cofanie, zaznaczenie, nagrywanie, fokus pola tekstowego), main buduje menu i odsyła polecenia (`menu:command`). | Menu natywne rysuje się nad widokiem przeglądarki (HTML byłby pod nim), ma systemowe skróty i wygląd. | Polecenia Edycja trafiają tam, gdzie jest fokus: do testowanej strony, do pola tekstowego panelu albo do drzewka projektu. Tytuł okna i `documentEdited` (macOS) pokazują niezapisane zmiany; zamknięcie pyta o zapis. Przybornik na pasku narzędzi to ikony z opisem w natywnym dymku (`title`) – dymek z CSS chowałby się pod widokiem przeglądarki. |
| ADR-14 | **Historia zmian projektu** w rendererze (`useProjectStore`: reducer, 200 kroków, łączenie zmian tego samego pola w ciągu 1,5 s). | Cofanie/ponawianie obejmuje każdą operację (edycja, przeciąganie, wklejanie, import, nagranie). | Identyfikatory nowych kroków są generowane przed wysłaniem akcji (reducer może wywołać funkcję edycji leniwie), a zaznaczenie przekazywane razem ze zmianą. |

---

## 2. Układ okna i przepływ danych

```
┌──────────────────────────────── okno aplikacji (BrowserWindow) ────────────────────────────────┐
│ Menu natywne: Plik | Edycja | Wstaw | Uruchom | Narzędzia (Raporty, Ustawienia) | Widok | Pomoc│
│ Pasek narzędzi: ← → ⟳ | adres | Przejdź | ● ⏸ ■ | ▶ ⤓ ↦ ⏭ | 🔍 ⏱ | środowisko              │
├──────────────────┬─┬──────────────────────────────────────────────┬─┬───────────────────────────┤
│ Drzewko projektu │║│ Karty                                        │║│ Właściwości               │
│  projekt         │║├──────────────────────────────────────────────┤║│  projektu / scenariusza / │
│   scenariusz     │║│ WebContentsView (persist:browser)            │║│  kroku; panel weryfikacji │
│    kroki ▸ 🔍 ⏱  │║│   + injected recorder / picker (IIFE)        │║│  (🔍)                     │
├──────────────────┴─┴──────────────────────────────────────────────┴─┴───────────────────────────┤
│ ⇤ Pasek stanu: przeglądarka, nagrywanie, odtwarzanie, projekt, adres                         ⇥ │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
Raporty i Ustawienia: okno (modal) nad obszarem roboczym; przeglądarka pod spodem zachowuje stan.

Renderer (React) ─ window.api (preload, contextBridge) ─ IPC + Zod + kontrola nadawcy ─ Main
Main: EmbeddedBrowser (widoki, karty) ──CDP 127.0.0.1──► Playwright Browser/Context/Page
      Recorder → (kroki) → renderer: projekt w pamięci → ProjectService → plik .trproj
      AppMenu ⇄ renderer (app:menuState / menu:command)
      RunService → Runner → AssertionEngine → RunRepository + reports/<runId>/
      ImportService / ExportService / ArchiveService
```

- Renderer zna tylko `shared/` i `window.api`. Każdy kanał ma schemat żądania i odpowiedzi; main sprawdza, że nadawcą jest okno panelu.
- Panel: `contextIsolation`, `sandbox`, bez `nodeIntegration`, CSP, blokada nawigacji i `window.open`.
- Karty przeglądarki: osobna partycja, uprawnienia tylko `clipboard-sanitized-write` i `fullscreen`, brak preloadu.
- Położenie widoku przeglądarki: renderer mierzy element `browser-viewport` (`ResizeObserver`) i wysyła `browser:setViewport`.

---

## 3. Model danych scenariusza (DSL v1)

```ts
// Lokalizator elementu: unia rozróżniana po `strategy`
type Locator =
  | { strategy: 'testId';      value: string }
  | { strategy: 'role';        role: AriaRole; name?: string; exact?: boolean }
  | { strategy: 'label';       value: string; exact?: boolean }
  | { strategy: 'placeholder'; value: string; exact?: boolean }
  | { strategy: 'text';        value: string; exact?: boolean }
  | { strategy: 'attribute';   name: string; value: string }   // np. name="email"
  | { strategy: 'css';         value: string }
  | { strategy: 'xpath';       value: string };

type Target = Locator & {
  alternatives?: Locator[];   // selektory zapasowe z nagrania
  frame?: Locator[];          // ścieżka iframe'ów (od strony głównej)
  nth?: number;               // tylko gdy nie da się inaczej; oznaczane ostrzeżeniem
};

type TextValue = string | { secret: string };     // sekret → lokalny magazyn

interface StepBase {
  id: string;                 // unikalny w scenariuszu
  type: string;
  description?: string;       // czytelny opis dla testera
  page?: string;              // alias karty, domyślnie "main"
  timeoutMs?: number;         // nadpisanie domyślnego timeoutu kroku
  disabled?: boolean;         // pominięcie kroku bez usuwania
}

type Step = StepBase & (
  | { type: 'navigate'; url: string }                       // względny lub absolutny
  | { type: 'click'; target: Target; button?: 'left'|'right'|'middle';
      clickCount?: number; modifiers?: Modifier[]; opensPage?: string } // popup → alias
  | { type: 'fill'; target: Target; value: TextValue }
  | { type: 'press'; target?: Target; key: string }         // np. Enter, Tab
  | { type: 'select'; target: Target; options: { value: string; label?: string }[] }
  | { type: 'check' | 'uncheck'; target: Target }
  | { type: 'upload'; target: Target; files: string[] }     // nazwy względem katalogu plików środowiska
  | { type: 'waitFor'; target: Target; state: 'visible'|'hidden'|'attached'|'detached' }
  | { type: 'wait'; durationMs: number }                    // 0–600 000 ms, przerywalne przez Stop
  | { type: 'waitForLoad'; state: 'load'|'domcontentloaded'|'networkidle' }
  | { type: 'waitForUrl'; expected: string; match: 'exact'|'contains'|'regex' }
  | { type: 'closePage' }
  | { type: 'runScenario'; scenarioId: string }            // wykonaj inny scenariusz projektu (np. „Logowanie”)
  // Asercje
  | { type: 'assertVisible' | 'assertHidden' | 'assertEnabled' | 'assertDisabled'; target: Target }
  | { type: 'assertChecked'; target: Target; checked: boolean }
  | { type: 'assertText';  target: Target; expected: string; match: 'exact'|'contains'|'regex' }
  | { type: 'assertValue'; target: Target; expected: TextValue; match: 'exact'|'contains'|'regex' }
  | { type: 'assertUrl';   expected: string; match: 'exact'|'contains'|'regex' }
  | { type: 'assertCount'; target: Target; expected: number; operator?: 'eq'|'gte'|'lte' }
);

interface Scenario {
  format: 'test-recorder-scenario';
  version: 1;
  id: string;                 // ^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$
  name: string;
  description?: string;
  baseUrl?: string;           // informacyjnie: „nagrane na”. Do odtwarzania służy lokalne środowisko
  createdAt: string;          // ISO-8601
  updatedAt: string;
  steps: Step[];              // unikalność id → superRefine
}
```

**Rozszerzalność:** nowe typy kroków dodajemy do unii, a schemat i Runner mają po jednym handlerze na typ (rejestr `type → handler`, wymuszony przez TypeScript jako `Record<Step['type'], Handler>`). Kompilator pilnuje, żeby żaden typ nie został bez obsługi. Zmiana niekompatybilna wymaga podbicia `version` i dodania migracji.

**Wywołanie scenariusza (`runScenario`):** odwołanie po `id` do innego scenariusza projektu – zmiana w „Logowaniu” działa od razu we wszystkich scenariuszach, które go używają. Kroki wywołanego scenariusza działają na tych samych kartach (alias `main` itd.); `page` i `timeoutMs` samego kroku są ignorowane. Logika odwołań w `shared/scenarioRefs.ts`: zależności (także pośrednie), brakujące scenariusze, pętle (A → B → A), przepinanie id. Brakujące odwołanie lub pętla blokują **zapis** projektu i odtwarzanie, ale nie otwarcie pliku (żeby dało się go poprawić). Renderer wysyła do `runner:start` szkic scenariusza + jego zależności (`library`). Runner rozwija wywołania (`expandScenario`, maks. 10 poziomów, 20 000 kroków po rozwinięciu), kontrola wstępna obejmuje kroki wywołanych scenariuszy (sekrety, adresy względne, pliki, regexy). Wyniki kroków zagnieżdżonych trafiają do `StepResult.children` (numer `3.2.1`, kolumna `run_steps.children`, JSON); błąd w środku → komunikat „Krok 1.2 (scenariusz „Logowanie”): …” i zrzut ekranu karty kroku zagnieżdżonego. Eksport: dialog podpowiada dołączenie używanych scenariuszy; import „jako kopia” przepina odwołania na kopie z tej samej paczki. Usunięcie używanego scenariusza wymaga potwierdzenia.

**Migracje:** `MigrationService` trzyma rejestr `{ fromVersion: n, migrate(raw: unknown): unknown }`. Plik jest parsowany jako `unknown`, odczytywana jest `version`, migracje wykonywane są łańcuchowo `n → n+1 → … → current`, a na końcu idzie walidacja Zod bieżącej wersji. Wersja wyższa od obsługiwanej daje błąd „nieobsługiwana wersja (wymagana nowsza aplikacja)”. Rejestr jest wstrzykiwany, więc mechanizm testujemy na migracjach testowych v1→v2→v3 bez sztucznego podbijania formatu produkcyjnego.

---

## 4. Moduły i odpowiedzialności

### main/
- **main.ts**: cykl życia, katalog konfiguracji (`--config-dir`, zmienna środowiskowa, ustawienie, domyślnie `~/.e2e_test_rec`), przełączniki CDP, okno, IPC, otwieranie plików `.trproj` / `.trscenario` / `.trpack` (argv, `open-file`, druga instancja – pliki czekają, aż panel wczyta projekt), pytanie o zapis przy zamykaniu.
- **AppMenu.ts**: menu aplikacji budowane ze stanu panelu, skróty, lista ostatnich projektów, kierowanie poleceń Edycja według fokusu.
- **EmbeddedBrowser.ts** (`BrowserHost`): karty `WebContentsView`, połączenie CDP, aktywna karta, nawigacja/wstecz/dalej/odśwież, popupy jako karty, układ widoku, cookies przez `session.cookies`, czyszczenie danych (`clearStorageData`, `clearCache`, `clearAuthCache`).
- **BrowserManager.ts** (`BrowserHost`): Chromium Playwrighta (persistent context) – używany w testach integracyjnych (headless).
- **SessionManager.ts**: sprawdzanie sesji (cookies domeny), migawka ciasteczek sesyjnych, czyszczenie danych przeglądarki po potwierdzeniu.
- **SecretStore.ts**, **RunService.ts** (jeden przebieg naraz, zdarzenia `runner:status`, retencja 200 przebiegów, przebiegi przerwane przy zamknięciu oznaczane przy starcie), **AppServices.ts** (składanie usług), **IpcHandlers.ts**, **Logger.ts**.

### engine/ (bez Electrona)
- **injected/** (IIFE in-page): recorder (capture: click, input, change, submit, wybrane klawisze; pola wrażliwe bez wartości; pomija zdarzenia syntetyczne), generator selektorów, picker „Wskaż element”. Obsługa shadow DOM i contenteditable.
- **EventCollector.ts**: podpinanie stron (filtr stron testowych), binding, normalizacja zdarzeń.
- **Recorder.ts / RecordingSession.ts**: grupowanie w kroki (seria `input` → jeden `fill`; label → `check`/`uncheck`; `select`; `upload`; nawigacja z paska adresu → `navigate`, nawigacja po kliknięciu nie jest krokiem; popup → `opensPage`), pauza/wznowienie.
- **SelectorEngine.ts**: `Target` → `Locator` (alternatywy przez `locator.or()`), ramki.
- **ScenarioEngine.ts**: operacje na krokach, walidacja.
- **Runner.ts**: kroki sekwencyjnie (opcjonalnie zakres `from..to` – „od kroku”, „jeden krok”; pozostałe `skipped`), auto-wait i polling (0/100/250/500/1000 ms) zamiast stałych `sleep`; timeout kroku 10 s, nawigacji 30 s; `AbortSignal`; kontrola wstępna (baseUrl dla adresów względnych, sekrety, pliki uploadu, wyrażenia regularne); użycie selektora zapasowego → ostrzeżenie; błąd → zrzut ekranu `reports/<runId>/step-NNN.png`, pozostałe kroki `notRun`; logi konsoli (z maskowaniem).
- **AssertionEngine.ts**: 9 asercji z polskimi komunikatami.

### import-export/
- **ExportService.ts**: `.trscenario` (JSON) oraz `.trpack` (ZIP: `manifest.json` z SHA-256 plików, `scenarios/<id>.json`, `metadata/export-info.json`). Ostrzeżenia przed zapisem (adresy bezwzględne, parametry wrażliwe w URL, wartości wyglądające na tokeny). Bez cookies, tokenów, localStorage, haseł, ścieżek lokalnych, środowisk.
- **ArchiveService.ts**: odczyt wyłącznie do pamięci: archiwum ≤ 50 MB, ≤ 505 wpisów, wpis ≤ 5 MB, suma ≤ 100 MB, współczynnik kompresji ≤ 200 dla wpisów > 512 KB (liczone strumieniowo); odrzucane: ścieżki absolutne, `..`, `\`, znaki sterujące, symlinki, wpisy szyfrowane, metody kompresji inne niż 0/8, duplikaty (także bez rozróżniania wielkości liter), nazwy spoza whitelisty.
- **ImportService.ts**: dwie fazy. `preview` → token po stronie main (`imp-…`, 30 min, maks. 5 oczekujących); statusy `ready | conflict | invalid`; decyzje `import | skip | copy (nowe ID) | replace`. `commit` w **jednej transakcji SQLite**; `replace` wymaga natywnego potwierdzenia. Importowany JavaScript nigdy nie jest wykonywany – pliki to dane walidowane Zod.
- **ProjectImporter.ts**: import do projektu w pamięci – podgląd konfliktów ze scenariuszami otwartego projektu, decyzje jak w `ImportService`, wynik zwracany do panelu (nic nie trafia do bazy).
- **MigrationService.ts**: łańcuch migracji wersji formatu, wersja przyszła → czytelny błąd.

### storage/
- **Database.ts** (`node:sqlite`, WAL, migracje schematu – wersja 3: `recent_projects`, `project_environment`; wersja 4: `run_steps.children` – wyniki kroków wywołanych scenariuszy), **EnvironmentRepository.ts**, **RunRepository.ts**, **ScenarioRepository.ts** (tylko odczyt scenariuszy poprzedniej wersji i testy).
- **ProjectService.ts**: odczyt (limit 50 MB, migracja scenariuszy, czytelne błędy), walidacja i atomowy zapis `.trproj`, lista ostatnich projektów (10), środowisko projektu.

### Katalog konfiguracji (domyślnie `~/.e2e_test_rec`)
```
data.db                 # SQLite: środowiska, przebiegi, sekrety (zaszyfrowane), ostatnie projekty,
                        #   środowiska projektów, scenariusze poprzedniej wersji (tylko do przeniesienia)
secret.key              # klucz AES-256 sekretów i migawki sesji (0600)
session-cookies.json    # migawka ciasteczek sesyjnych (zaszyfrowana)
electron/               # dane Electrona, w tym profil przeglądarki (Partitions/browser)
reports/<runId>/        # zrzuty ekranu błędów
logs/app.log            # dziennik aplikacji
```

---

## 5. Struktura projektu

```
src/
  main/          main.ts, AppMenu.ts, AppServices.ts, BrowserHost.ts, EmbeddedBrowser.ts, BrowserManager.ts,
                 SessionManager.ts, SecretStore.ts, RunService.ts, IpcHandlers.ts, ConfigLocation.ts, Logger.ts
  preload/       preload.ts
  renderer/src/  App.tsx (układ trzech kolumn, polecenia), state/ (useProjectStore – historia, projectOps),
                 components/ (Toolbar, ProjectTree, PropertiesPanel, StepForm, VerifyPanel, TabStrip,
                 BrowserViewport, RunView, dialogi…), pages/ (Reports, Settings), hooks/, i18n/pl.ts
  engine/        Recorder, RecordingSession, EventCollector, SelectorEngine, ElementPicker, ScenarioEngine,
                 Runner, AssertionEngine, injected/
  import-export/ ArchiveService, ExportService, ImportService, ProjectImporter, MigrationService
  storage/       Database, ProjectService, ScenarioRepository, EnvironmentRepository, RunRepository
  shared/        schematy Zod, kanały IPC, typy, opisy kroków
tests/           unit/, integration/, e2e/ (Playwright _electron), packaged/, fixtures/
```

---

## 6. Strategia testów

- **Unit:** schematy, grupowanie zdarzeń, migracje, archiwa (złośliwe ZIP-y budowane w teście), logika Runnera, dispatcher IPC.
- **Integracja (Playwright headless + fixture CRM):** nagrywanie, odtwarzanie i asercje (pozytywne i negatywne), shadow DOM, contenteditable, popupy, sesja, import/eksport, transakcyjność.
- **A → B:** dwa katalogi konfiguracji i dwa serwery na różnych portach: nagranie i eksport na A, import na B, odtworzenie na serwerze B; sprawdzenie, że paczka nie zawiera hasła, cookies ani ścieżek lokalnych.
- **E2E (`npm run test:e2e`):** zbudowana aplikacja przez Playwright `_electron`, przeglądarka osadzona sterowana przez CDP: nawigacja, położenie widoku, chowanie widoku przy oknach dialogowych, chowanie bocznych kolumn, nagrywanie do drzewka, 🔍 weryfikacja i ⏱ oczekiwanie, właściwości, cofanie/ponawianie, kopiuj/wklej, zapis projektu i ponowne otwarcie, odtwarzanie (szkic, od kroku, jeden krok), raporty, import/eksport do projektu, otwieranie `.trproj`/`.trpack` z argumentu, przeniesienie scenariuszy poprzedniej wersji. Zrzuty całego okna (panel + widok przeglądarki) w `test-results/screens`.
- **Spakowana aplikacja (`npm run test:packaged`):** to samo na zbudowanej paczce z `release/`.

---

## 7. Etapy

| Etap | Zakres | Stan |
|------|--------|------|
| 1. Fundament | electron-vite, bezpieczne okno, typowane IPC z Zod, przeglądarka, sesja | gotowe |
| 2. Recorder | in-page recorder, selektory, sekrety, popupy, pauza | gotowe |
| 3. Scenario Engine | SQLite, edytor kroków, asercje „Wskaż element”, środowiska, sekrety | gotowe |
| 4. Runner | odtwarzanie, asercje, zrzuty, logi konsoli, raporty | gotowe |
| 5. Import/Export | `.trscenario`, `.trpack`, podgląd, decyzje, transakcja, migracje, A→B | gotowe |
| 6. Dopracowanie | przeglądarka osadzona w oknie, shadow DOM, contenteditable, smoke UI, paczki Windows/macOS | gotowe |
| 7. Obszar roboczy jak w IDE | projekty `.trproj`, menu natywne, trzy kolumny (drzewko, przeglądarka, właściwości), przybornik z ikonami, 🔍 weryfikacja, ⏱ kroki oczekiwania, cofanie/ponawianie, schowek, przeciąganie, odtwarzanie od kroku / jednego kroku / wszystkich | gotowe |

---

## 8. Znane ograniczenia

- **Wstecz/dalej** w trakcie nagrywania nie są nagrywane jako krok.
- **Drag&drop, canvas, menu na hover**: poza MVP (DSL łatwo rozszerzyć o `hover`).
- **Sumy kontrolne** chronią przed uszkodzeniem, nie przed celową podmianą (brak podpisu paczek).
- **Port CDP** na `127.0.0.1` (ADR-1) – dostępny lokalnie dla innych procesów podczas działania aplikacji.
- **Przeglądarka = Chromium Electrona** – testowana aplikacja widzi User-Agent Chromium tej wersji; inne silniki (Firefox, WebKit) poza zakresem.
- Paczki są podpisane ad-hoc (macOS) / niepodpisane (Windows) – przy pierwszym uruchomieniu system może wyświetlić ostrzeżenie.
