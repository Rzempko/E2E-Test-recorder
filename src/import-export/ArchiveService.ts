import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { AppError } from '../shared/errors';

/**
 * Odczyt i zapis archiwów ZIP (.trpack).
 *
 * Archiwum importowane jest NIEZAUFANE. Zabezpieczenia:
 *  - archiwum nigdy nie jest rozpakowywane na dysk – pliki trafiają tylko
 *    do pamięci (ZIP slip nie ma gdzie zadziałać), a nazwy i tak są sprawdzane:
 *    brak ścieżek absolutnych, „..”, „\”, liter dysków, znaków sterujących;
 *  - biała lista nazw plików (przekazywana przez wywołującego);
 *  - limity: rozmiar archiwum, liczba wpisów, rozmiar wpisu i suma rozmiarów
 *    liczone z FAKTYCZNIE rozpakowanych bajtów (nagłówki mogą kłamać),
 *    współczynnik kompresji (bomby dekompresyjne);
 *  - odrzucane: duplikaty nazw (także różniące się wielkością liter),
 *    dowiązania symboliczne, wpisy szyfrowane, nieznane metody kompresji.
 */

export interface ArchiveLimits {
  maxArchiveBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  /** Maksymalny stosunek rozmiaru po/przed dekompresją (dla wpisów > ratioThresholdBytes). */
  maxRatio: number;
  ratioThresholdBytes: number;
}

export const DEFAULT_LIMITS: ArchiveLimits = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntries: 505,
  maxEntryBytes: 5 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  maxRatio: 200,
  ratioThresholdBytes: 512 * 1024,
};

const fail = (message: string, cause?: unknown) =>
  new AppError('IMPORT_FAILED', message, cause === undefined ? undefined : { cause });

/** Bezpieczna nazwa wpisu: ścieżka względna, separatory „/”, bez „..” i znaków specjalnych. */
export function isSafeEntryName(name: string): boolean {
  if (name.length === 0 || name.length > 255) return false;
  if (/[\u0000-\u001f\u007f\\:*?"<>|]/.test(name)) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.replace(/\/$/, '').split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function readLimited(stream: Readable, maxBytes: number, onBytes: (n: number) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const stop = (error: Error) => {
      if (done) return;
      done = true;
      stream.destroy();
      reject(error);
    };
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      try {
        onBytes(chunk.length);
      } catch (error) {
        stop(error as Error);
        return;
      }
      if (size > maxBytes) {
        stop(fail(`Plik w archiwum przekracza dopuszczalny rozmiar ${Math.round(maxBytes / 1024 / 1024)} MB.`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (error) => stop(fail(`Uszkodzone dane w archiwum: ${error.message}`, error)));
    stream.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

/**
 * Wczytuje archiwum do pamięci. `allow` decyduje, które nazwy plików są
 * dopuszczalne (katalogi są pomijane).
 */
export async function readArchive(
  buffer: Buffer,
  allow: (name: string) => boolean,
  limits: ArchiveLimits = DEFAULT_LIMITS,
): Promise<Map<string, Buffer>> {
  if (buffer.length > limits.maxArchiveBytes) {
    throw fail(`Archiwum jest zbyt duże (limit ${Math.round(limits.maxArchiveBytes / 1024 / 1024)} MB).`);
  }
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(buffer, {
      lazyEntries: true,
      decodeStrings: true,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch (error) {
    throw fail(`Plik nie jest poprawnym archiwum ZIP: ${(error as Error).message}`, error);
  }
  if (zip.entryCount > limits.maxEntries) {
    zip.close();
    throw fail(`Archiwum zawiera zbyt wiele plików (${zip.entryCount}, limit ${limits.maxEntries}).`);
  }

  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  let total = 0;

  return new Promise<Map<string, Buffer>>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      zip.close();
      if (error) reject(error instanceof AppError ? error : fail(`Nie udało się odczytać archiwum: ${error.message}`, error));
      else resolve(files);
    };

    zip.on('error', (error: Error) => {
      // yauzl zgłasza tu m.in. niebezpieczne nazwy („..”, ścieżki absolutne)
      finish(/invalid relative path|absolute path|invalid characters/i.test(error.message)
        ? fail(`Archiwum zawiera niebezpieczną ścieżkę pliku (${error.message}).`, error)
        : error);
    });
    zip.on('end', () => finish(null));
    zip.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        const name = entry.fileName;
        if (!isSafeEntryName(name)) throw fail(`Archiwum zawiera niebezpieczną ścieżkę pliku: „${name.slice(0, 100)}”.`);
        const key = name.toLowerCase();
        if (seen.has(key)) throw fail(`Archiwum zawiera zduplikowany plik: „${name}”.`);
        seen.add(key);

        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (mode === 0o120000) throw fail(`Archiwum zawiera dowiązanie symboliczne: „${name}”.`);
        if (name.endsWith('/')) {
          zip.readEntry();
          return;
        }
        if (!allow(name)) throw fail(`Archiwum zawiera nieoczekiwany plik: „${name}”.`);
        if (entry.isEncrypted()) throw fail(`Plik „${name}” w archiwum jest zaszyfrowany.`);
        if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
          throw fail(`Plik „${name}” używa nieobsługiwanej metody kompresji.`);
        }
        if (entry.uncompressedSize > limits.maxEntryBytes) {
          throw fail(`Plik „${name}” jest zbyt duży (${Math.round(entry.uncompressedSize / 1024)} KB).`);
        }
        if (
          entry.uncompressedSize > limits.ratioThresholdBytes &&
          entry.uncompressedSize / Math.max(entry.compressedSize, 1) > limits.maxRatio
        ) {
          throw fail(`Plik „${name}” ma podejrzanie wysoki współczynnik kompresji (możliwa bomba dekompresyjna).`);
        }

        const stream = await zip.openReadStreamPromise(entry);
        const data = await readLimited(stream, limits.maxEntryBytes, (n) => {
          total += n;
          if (total > limits.maxTotalBytes) {
            throw fail(`Łączny rozmiar plików w archiwum przekracza limit ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB.`);
          }
        });
        files.set(name, data);
        zip.readEntry();
      })().catch((error: unknown) => finish(error as Error));
    });
    zip.readEntry();
  });
}

/** Tworzy archiwum ZIP z podanych plików (kolejność zachowana). */
export function writeArchive(entries: Array<{ name: string; data: Buffer }>, mtime: Date = new Date()): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    for (const e of entries) {
      if (!isSafeEntryName(e.name)) {
        reject(new AppError('EXPORT_FAILED', `Niepoprawna nazwa pliku w archiwum: ${e.name}`));
        return;
      }
      zip.addBuffer(e.data, e.name, { mtime, mode: 0o100644, compress: true });
    }
    zip.end();
  });
}
