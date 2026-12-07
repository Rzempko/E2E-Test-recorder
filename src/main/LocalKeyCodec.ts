import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from '../shared/errors';
import type { SecretCodec } from './SessionManager';

/**
 * Szyfrowanie AES-256-GCM kluczem zapisanym w katalogu konfiguracji
 * (plik `secret.key`, uprawnienia 0600), bez pęku kluczy systemu.
 *
 * Hasła do testowanych systemów muszą dać się odczytać (Runner wpisuje je
 * w pola formularzy), więc nie mogą być przechowywane jako skrót (hash).
 * Klucz lokalny chroni przed przypadkowym ujawnieniem (podgląd bazy, kopia
 * bazy bez klucza), ale nie przed osobą z dostępem do całego katalogu
 * konfiguracji.
 */
const PREFIX = 'v1:';
const KEY_BYTES = 32;

export function createLocalKeyCodec(keyFile: string): SecretCodec {
  let key: Buffer | null = null;
  const loadKey = (): Buffer => {
    if (key) return key;
    if (existsSync(keyFile)) {
      const raw = readFileSync(keyFile);
      if (raw.length !== KEY_BYTES) throw new AppError('INTERNAL', `Plik klucza ${keyFile} jest uszkodzony.`);
      key = raw;
    } else {
      mkdirSync(dirname(keyFile), { recursive: true });
      const fresh = randomBytes(KEY_BYTES);
      writeFileSync(keyFile, fresh, { mode: 0o600, flag: 'wx' });
      key = fresh;
    }
    return key;
  };

  return {
    kind: 'aes-256-gcm-local',
    encode(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', loadKey(), iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    decode(encoded) {
      if (!encoded.startsWith(PREFIX)) throw new AppError('INTERNAL', 'Nieznany format zaszyfrowanej wartości.');
      const buf = Buffer.from(encoded.slice(PREFIX.length), 'base64');
      try {
        const decipher = createDecipheriv('aes-256-gcm', loadKey(), buf.subarray(0, 12));
        decipher.setAuthTag(buf.subarray(12, 28));
        return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
      } catch (error) {
        throw new AppError('INTERNAL', 'Nie można odszyfrować wartości – klucz secret.key został zmieniony lub dane są uszkodzone. Ustaw sekret ponownie.', {
          cause: error,
        });
      }
    },
  };
}
