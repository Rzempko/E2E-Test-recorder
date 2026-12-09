import { randomSuffix } from '../shared/ids';
import { AppError } from '../shared/errors';
import type { Database } from '../storage/Database';
import { plainCodec, type SecretCodec } from './SessionManager';

export const MAX_STORED_FILE_BYTES = 25 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 500 * 1024 * 1024;

export interface StoredFileInfo {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  updatedAt: string;
}

interface StoredFileRow extends Omit<StoredFileInfo, 'mimeType' | 'updatedAt'> {
  mime_type: string;
  data: string;
  codec: string;
  updated_at: string;
}

export interface UploadFilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export class FileStore {
  constructor(
    private readonly database: Database,
    private readonly codec: SecretCodec = plainCodec,
  ) {}

  list(): StoredFileInfo[] {
    const rows = this.database.db
      .prepare('SELECT id, name, mime_type, size, updated_at FROM uploaded_files ORDER BY name COLLATE NOCASE, id')
      .all() as unknown as Array<Pick<StoredFileRow, 'id' | 'name' | 'mime_type' | 'size' | 'updated_at'>>;
    return rows.map((row) => ({ id: row.id, name: row.name, mimeType: row.mime_type, size: row.size, updatedAt: row.updated_at }));
  }

  add(name: string, mimeType: string, base64: string, now = new Date()): StoredFileInfo {
    if (base64.length > Math.ceil(MAX_STORED_FILE_BYTES / 3) * 4) {
      throw new AppError('VALIDATION', 'Plik przekracza limit 25 MB.');
    }
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length > MAX_STORED_FILE_BYTES || buffer.toString('base64') !== base64) {
      throw new AppError('VALIDATION', 'Plik ma nieobsługiwany rozmiar albo niepoprawną zawartość. Limit wynosi 25 MB.');
    }
    const cleanName = name.split(/[\\/]/).pop()?.replace(/[<>:"|?*\u0000-\u001f]/g, '_').slice(0, 255);
    if (!cleanName || cleanName === '.' || cleanName === '..') throw new AppError('VALIDATION', 'Niepoprawna nazwa pliku.');
    const total = this.database.db.prepare('SELECT COALESCE(SUM(size), 0) AS size FROM uploaded_files').get() as { size: number };
    if (total.size + buffer.length > MAX_LIBRARY_BYTES) throw new AppError('VALIDATION', 'Biblioteka plików osiągnęła limit 500 MB. Usuń nieużywane pliki.');
    const id = `file-${randomSuffix(16)}`;
    const updatedAt = now.toISOString();
    this.database.db
      .prepare('INSERT INTO uploaded_files (id, name, mime_type, size, data, codec, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, cleanName, mimeType.slice(0, 255), buffer.length, this.codec.encode(base64), this.codec.kind, updatedAt);
    return { id, name: cleanName, mimeType: mimeType.slice(0, 255), size: buffer.length, updatedAt };
  }

  get(id: string): UploadFilePayload | undefined {
    const row = this.database.db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(id) as unknown as StoredFileRow | undefined;
    if (!row) return undefined;
    if (row.codec !== this.codec.kind) throw new AppError('INTERNAL', `Plik ${row.name} jest zaszyfrowany innym kluczem. Importuj go ponownie.`);
    return {
      name: row.name,
      mimeType: row.mime_type || 'application/octet-stream',
      buffer: Buffer.from(this.codec.decode(row.data), 'base64'),
    };
  }

  has(id: string): boolean {
    return this.database.db.prepare('SELECT 1 FROM uploaded_files WHERE id = ?').get(id) !== undefined;
  }

  delete(id: string): void {
    this.database.db.prepare('DELETE FROM uploaded_files WHERE id = ?').run(id);
  }
}
