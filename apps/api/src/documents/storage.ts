import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';

const STORAGE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether a name has the shape of a server-generated storage key (random UUID v4, no extension). */
export const isStorageKey = (name: string) => STORAGE_KEY.test(name);

/** Where original uploaded files live. Implementations must never derive paths from user input. */
export interface DocumentStorage {
  /**
   * Stores new bytes and returns their key. With `key` (a key the caller chose and journaled first, AP-040R), the file
   * is written under that key, and never over an existing file; without it, a new random key is chosen.
   */
  put(bytes: Uint8Array, key?: string): Promise<string>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  /** Whether the stored file is present (AP-038A export reports missing files without reading them). */
  exists(key: string): Promise<boolean>;
  /** AP-SCORM-02: `length` bytes from `start`, without reading the rest of the file. Fails before the first byte when the file is missing. */
  openRange?(key: string, start: number, length: number): Promise<Readable>;
}

/** Part of a stored file (`length` of at least 1), also for a storage that can only read whole files. */
export async function openStoredRange(storage: DocumentStorage, key: string, start: number, length: number): Promise<Readable> {
  if (storage.openRange) return storage.openRange(key, start, length);
  return Readable.from([(await storage.read(key)).subarray(start, start + length)]);
}

/**
 * Private local directory (outside the repository and every public web directory, see config).
 * Files get server-generated opaque names (random UUIDs, no extension) and owner-only permissions.
 * Keys are validated, so a stored key can never point outside the directory (no path traversal).
 */
export class LocalDocumentStorage implements DocumentStorage {
  readonly root: string;
  private ready: Promise<unknown> | null = null;

  /**
   * `createRoot`: create the directory on first write (local development and tests). Production passes false, so a
   * missing directory (for example the bucket mount point) makes writes fail instead of silently landing on the
   * container's temporary disk (AP-040B).
   */
  constructor(
    root: string,
    private readonly options: { createRoot: boolean } = { createRoot: true },
  ) {
    this.root = resolve(root);
  }

  private pathFor(key: string): string {
    if (!STORAGE_KEY.test(key)) throw new Error('Invalid document storage key');
    const path = join(this.root, key);
    if (dirname(path) !== this.root) throw new Error('Invalid document storage key');
    return path;
  }

  async put(bytes: Uint8Array, chosenKey?: string): Promise<string> {
    if (this.options.createRoot) {
      this.ready ??= mkdir(this.root, { recursive: true, mode: 0o700 });
      await this.ready;
    }
    const key = chosenKey ?? randomUUID();
    // `wx`: never overwrite an existing file.
    await writeFile(this.pathFor(key), bytes, { flag: 'wx', mode: 0o600 });
    return key;
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async openRange(key: string, start: number, length: number): Promise<Readable> {
    const file = await open(this.pathFor(key), 'r');
    // The stream closes the file when it ends or is destroyed.
    return file.createReadStream({ start, end: start + length - 1 });
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.pathFor(key))).isFile();
    } catch {
      return false;
    }
  }
}
