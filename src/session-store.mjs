import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { ProtocolError } from './transport.mjs';

/* "Stay signed in": the tado° refresh token, and only it (never a password: Tado° Manager never sees one; never the
   short-lived access token), encrypted with the system keyring (Electron safeStorage) before it touches the disk.
   Refused when no keyring is available. tado° rotates the refresh token at each use, so every new one replaces
   the file; a token rejected by tado° deletes it. */

const METHODS = new Set(['device', 'web']);

export class SessionStore {
  #queue = Promise.resolve();
  constructor({ file, cipher }) { this.file = file; this.cipher = cipher; }
  get available() { return this.cipher.available(); }

  async load() {
    let bytes;
    try { bytes = await readFile(this.file); } catch { return null; }
    try {
      if (!this.available) return null;
      const value = JSON.parse(await this.cipher.decrypt(bytes));
      if (value?.version !== 1 || !METHODS.has(value.method) || typeof value.refresh !== 'string'
        || !value.refresh || value.refresh.length > 4096) throw new Error('invalid');
      return { refresh: value.refresh, method: value.method };
    } catch {
      // Unreadable (other keyring, tampered file): forgotten rather than trusted.
      await this.remove();
      return null;
    }
  }
  // Writes are serialised: a rotation must never be overwritten by the token it replaced.
  save({ refresh, method }) {
    return this.#run(async () => {
      if (!this.available) throw new ProtocolError('LOCAL_STORAGE_UNAVAILABLE');
      if (!METHODS.has(method) || typeof refresh !== 'string' || !refresh || refresh.length > 4096) {
        throw new ProtocolError('INVALID_TOKEN');
      }
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, await this.cipher.encrypt(JSON.stringify({ version: 1, method, refresh })), { mode: 0o600 });
      await rename(temporary, this.file);
    });
  }
  remove() { return this.#run(() => rm(this.file, { force: true })); }
  #run(task) {
    const next = this.#queue.then(task, task);
    this.#queue = next.catch(() => {});
    return next;
  }
}
