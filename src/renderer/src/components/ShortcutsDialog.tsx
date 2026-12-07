import { Modal } from './ui';

const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl';

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Projekt',
    items: [
      [`${mod}+Shift+N`, 'Nowy projekt'],
      [`${mod}+O`, 'Otwórz projekt'],
      [`${mod}+S`, 'Zapisz projekt'],
      [`${mod}+Shift+S`, 'Zapisz projekt jako…'],
      [`${mod}+N`, 'Nowy scenariusz'],
      [`${mod}+I / ${mod}+E`, 'Import / eksport scenariuszy'],
    ],
  },
  {
    title: 'Edycja',
    items: [
      [`${mod}+Z / ${isMac ? '⌘+Shift+Z' : 'Ctrl+Y'}`, 'Cofnij / ponów (cały projekt)'],
      [`${mod}+C / X / V`, 'Kopiuj / wytnij / wklej krok lub scenariusz'],
      [`${mod}+D`, 'Duplikuj'],
      ['Delete', 'Usuń zaznaczony krok lub scenariusz'],
      ['Alt+↑ / Alt+↓', 'Przenieś krok'],
      [`${mod}+/`, 'Włącz / pomiń krok'],
      [`${mod}+F`, 'Szukaj w projekcie'],
      ['↑ ↓ ← →', 'Poruszanie się po drzewku'],
    ],
  },
  {
    title: 'Narzędzia',
    items: [
      [`${mod}+Shift+V`, '🔍 Weryfikacja – wskaż element i wybierz sprawdzenia'],
      [`${mod}+Shift+W`, '⏱ Oczekiwanie'],
    ],
  },
  {
    title: 'Uruchamianie',
    items: [
      ['F9', 'Nagrywaj / zatrzymaj nagrywanie'],
      ['F8', 'Wstrzymaj / wznów nagrywanie'],
      ['F5', 'Odtwórz scenariusz'],
      ['F6', 'Odtwórz od zaznaczonego kroku'],
      ['Shift+F6', 'Odtwórz do zaznaczonego kroku'],
      ['F10', 'Wykonaj zaznaczony krok'],
      [`${mod}+F5`, 'Odtwórz wszystkie scenariusze'],
      ['Shift+F5', 'Zatrzymaj odtwarzanie'],
    ],
  },
  {
    title: 'Widok i narzędzia',
    items: [
      [`${mod}+R`, 'Raporty z uruchomień'],
      [`${mod}+,`, 'Ustawienia'],
      [`${mod}+Shift+1 / 2`, 'Pokaż/ukryj panel projektu / właściwości'],
    ],
  },
];

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Skróty klawiszowe" onClose={onClose} wide>
      <div className="shortcuts">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            <dl>
              {g.items.map(([keys, label]) => (
                <div key={keys + label} className="shortcut">
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
