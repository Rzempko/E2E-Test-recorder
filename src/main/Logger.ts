import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Prosty logger do pliku w katalogu konfiguracji (+ konsola). */
export class Logger {
  private readonly file: string | null;

  constructor(logDir: string | null) {
    if (logDir) {
      try {
        mkdirSync(logDir, { recursive: true });
        this.file = join(logDir, 'app.log');
      } catch {
        this.file = null;
      }
    } else {
      this.file = null;
    }
  }

  info(message: string): void {
    this.write('INFO', message);
  }

  warn(message: string): void {
    this.write('WARN', message);
  }

  error(message: string): void {
    this.write('ERROR', message);
  }

  private write(level: string, message: string): void {
    const line = `${new Date().toISOString()} ${level} ${message}`;
    if (level === 'ERROR') console.error(line);
    else console.log(line);
    if (this.file) {
      try {
        appendFileSync(this.file, `${line}\n`, 'utf8');
      } catch {
        // log nie może przerwać działania aplikacji
      }
    }
  }
}
