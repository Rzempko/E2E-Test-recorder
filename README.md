# Test Recorder

Aplikacja desktopowa (Windows, macOS) do nagrywania i odtwarzania testów E2E aplikacji webowych. Działa w całości lokalnie.

Praca wygląda jak w IDE: **projekt** (jeden plik `.trproj`) zawiera **scenariusze**, a scenariusze – **kroki**. Okno:

- **menu** (Plik, Edycja, Wstaw, Uruchom, Narzędzia, Widok, Pomoc) – z menu **Narzędzia** otwierasz **Raporty** (Ctrl+R) i **Ustawienia** (Ctrl+,) w oknie nad obszarem roboczym;
- **pasek narzędzi**: wstecz/dalej/odśwież, adres strony i **przybornik** z ikonami (opis i skrót pokazuje dymek po najechaniu): ● nagrywanie, ⏸ pauza, ■ stop, ▶ odtwórz, ⤓ od kroku, ↦ jeden krok, ⏭ wszystkie scenariusze, 🔍 weryfikacja, ⏱ oczekiwanie; obok wybór środowiska projektu;
- **trzy kolumny**: po lewej drzewko projektu (scenariusze i ich kroki), pośrodku przeglądarka – stały obszar roboczy, po prawej właściwości zaznaczonego projektu, scenariusza albo kroku;
- **pasek stanu** – przyciski ⇤ / ⇥ na jego końcach chowają i pokazują boczne kolumny (także Ctrl+Shift+1 / Ctrl+Shift+2); szerokość kolumn zmienisz, przeciągając dzielniki.

## Jak używać

1. **Plik → Nowy projekt** albo **Otwórz projekt…**. Przy starcie otwiera się ostatni projekt. Projekt zapisujesz w całości (**Ctrl+S**); niezapisane zmiany oznacza kropka w drzewku i tytule okna, a przy zamykaniu aplikacja zapyta o zapis.
2. **Zaloguj się** do testowanej aplikacji w przeglądarce pośrodku okna. Sesja (cookies) zostaje zapamiętana także po ponownym uruchomieniu.
3. Wejdź na stronę startową testu i kliknij **●** (F9). Kroki pojawiają się na żywo w drzewku. Nagrywanie trafia do zaznaczonego scenariusza, po zaznaczonym kroku; bez zaznaczenia powstaje nowy scenariusz. **■** (F9) kończy nagrywanie. Hasła nie są zapisywane: pole hasła staje się odwołaniem do sekretu.
4. **🔍 Weryfikacja** (Ctrl+Shift+V): wskaż element w przeglądarce i zaznacz, co ma być prawdą w tym kroku – widoczność, tekst, wartość pola, zaznaczenie, dostępność, liczba elementów, adres strony. Działa też w trakcie nagrywania (nagrywanie jest wtedy wstrzymywane).
5. **⏱ Oczekiwanie** (Ctrl+Shift+W) dodaje krok czekania po zaznaczonym kroku. Rodzaj zmienisz we właściwościach: stały czas, element (widoczny/ukryty), załadowanie strony (load / DOM / koniec ruchu sieciowego) albo adres strony.
6. Kroki edytujesz we **właściwościach** po prawej; w drzewku możesz je przeciągać (także między scenariuszami), kopiować i wklejać (Ctrl+C / Ctrl+V), duplikować (Ctrl+D), pomijać (Ctrl+/) i usuwać (Delete). Każdą zmianę cofniesz (Ctrl+Z) i ponowisz. Menu kontekstowe (prawy przycisk) ma te same polecenia.
7. **▶** (F5) odtwarza zaznaczony scenariusz – także niezapisane zmiany. **⤓** (F6) odtwarza od zaznaczonego kroku, **↦** (F10) wykonuje tylko zaznaczony krok, **⏭** (Ctrl+F5) odtwarza wszystkie scenariusze projektu. Status każdego kroku widać w drzewku, a błąd ze zrzutem ekranu – we właściwościach kroku. Pełne raporty: **Narzędzia → Raporty z uruchomień**.

Wszystkie skróty: **Pomoc → Skróty klawiszowe**.

### Środowiska i sekrety (Ustawienia)

- **Środowisko** to nazwa i adres bazowy, np. `https://test-01.firma.pl`. Scenariusze zapisują adresy względne (`/klienci/nowy`), więc ten sam projekt można odtworzyć na innym serwerze, wybierając inne środowisko na pasku narzędzi. Przypisanie środowiska do projektu jest zapisywane lokalnie (nie w pliku projektu).
- **Sekrety** (hasła, tokeny) są przechowywane w lokalnej bazie SQLite, zaszyfrowane (AES-256-GCM) kluczem z pliku `secret.key` w katalogu konfiguracji. Aplikacja nie korzysta z pęku kluczy systemu. Sekrety nigdy nie trafiają do scenariuszy ani do eksportu. Nie są przechowywane jako skrót (hash), bo przy odtwarzaniu aplikacja musi wpisać prawdziwe hasło w formularz.
- **Sesja przeglądarki**: tu sprawdzisz, czy jesteś zalogowany, i wyczyścisz dane przeglądarki (cookies, localStorage, pamięć podręczną).
- **Katalog konfiguracji**: domyślnie `~/.e2e_test_rec` (Windows: `C:\Users\<użytkownik>\.e2e_test_rec`). Można go zmienić w Ustawieniach, parametrem `--config-dir=<ścieżka>` albo zmienną `E2E_TEST_REC_CONFIG_DIR`.

### Przenoszenie na inny komputer

- **Cały projekt**: skopiuj plik `.trproj` (albo trzymaj go w repozytorium git – to czytelny JSON). Plik zawiera tylko scenariusze; środowiska, sekrety, cookies, sesja i raporty zostają na komputerze.
- **Wybrane scenariusze**: **Plik → Eksportuj scenariusze…** zapisuje jeden scenariusz jako `.trscenario`, kilka jako paczkę `.trpack`.
- **Import**: **Plik → Importuj scenariusze…** albo dwuklik na pliku – scenariusze trafiają do otwartego projektu. Przed importem zobaczysz podgląd z decyzją dla każdego scenariusza (importuj / pomiń / kopia z nowym ID / zastąp). Zastąpienie wymaga dodatkowego potwierdzenia. Import wykonuje się w całości albo wcale.
- **Scenariusze z poprzedniej wersji** (zapisane w bazie): przy pierwszym uruchomieniu trafiają do nowego, niezapisanego projektu – zapisz go w wybranym folderze.
- Na nowym komputerze przypisz środowisko i ustaw brakujące sekrety (aplikacja pokaże, których brakuje).

## Budowanie

Wymagania: Node.js 22, npm.

```bash
npm install
npm run dev            # uruchomienie w trybie deweloperskim
npm run typecheck
npm test               # testy jednostkowe i integracyjne
npm run test:e2e       # testy całej aplikacji (Electron)
```

Testy integracyjne używają Chromium Playwrighta w trybie headless: przed pierwszym uruchomieniem wykonaj `npm run browsers:install`. Sama aplikacja go nie potrzebuje, bo używa przeglądarki wbudowanej w Electron.

### Wersje standalone

| System | Polecenie | Wynik w `release/` |
|--------|-----------|--------------------|
| Windows (budowane **na Windows**) | `npm run dist:win` | `Test Recorder-<wersja>-portable.exe` (jeden plik) oraz `…-x64.zip` (rozpakowany katalog) |
| macOS (budowane **na macOS**) | `npm run dist:mac` | `Test Recorder-<wersja>-<arch>.dmg` oraz `.zip` |

Po zbudowaniu `npm run test:packaged` sprawdza spakowaną aplikację (nagranie → odtworzenie → eksport → import).

Paczki nie są podpisane certyfikatem:

- **macOS**: przy pierwszym uruchomieniu kliknij aplikację prawym przyciskiem → **Otwórz**.
- **Windows**: SmartScreen może pokazać ostrzeżenie → **Więcej informacji** → **Uruchom mimo to**.

Architektura i decyzje projektowe: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
