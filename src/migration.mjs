import { cp, mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/* Data written under the former technical name "mytado" (the application was called MyTado).
   The data folder follows the technical name (~/.config/mytado → ~/.config/tadomngr), and so does the keyring
   entry that encrypts the pairing and the kept session ("mytado" → "tadomngr" Safe Storage): the encrypted files
   cannot be read under the new name. They are decrypted by a short process running under the former name (see
   electron/legacy-decrypt.mjs), then encrypted again with the current key. */
export const LEGACY = Object.freeze({ name: 'mytado', flag: '--tadomngr-legacy-decrypt', desktop: 'mytado.desktop' });
// Tado° Manager's own files. Chromium's state (caches, local storage) is left behind.
export const SECRETS = Object.freeze(['homekit-pairing.bin', 'tado-session.bin']);
export const PLAIN = Object.freeze(['local-autopilot.json', 'local-journal.jsonl', 'local-period.json', 'local-history']);

const exists = p => stat(p).then(() => true, () => false);

/* Moves the data from the former folder into the current one. Never overwrites a file already there.
   The former folder is renamed "<folder>.migrated" only once everything is written: after a failure it is
   untouched and the next launch tries again. decrypt(paths) → plaintexts (same order); encrypt(text) → bytes (or a promise of them).
   Returns 'none' (nothing to move) or the list of what was moved. Throws on failure. */
export async function migrateLegacy({ oldDir, newDir, decrypt, encrypt }) {
  if (path.resolve(oldDir) === path.resolve(newDir) || !(await exists(oldDir))) return 'none';
  const secrets = [];
  for (const name of SECRETS) {
    if (await exists(path.join(oldDir, name)) && !(await exists(path.join(newDir, name)))) secrets.push(name);
  }
  const texts = secrets.length ? await decrypt(secrets.map(name => path.join(oldDir, name))) : [];
  if (!Array.isArray(texts) || texts.length !== secrets.length || texts.some(t => typeof t !== 'string' || !t)) {
    throw new Error('LEGACY_DECRYPT_FAILED');
  }
  await mkdir(newDir, { recursive: true, mode: 0o700 });
  const moved = [];
  for (const name of PLAIN) {
    const from = path.join(oldDir, name), to = path.join(newDir, name);
    if (!(await exists(from)) || await exists(to)) continue;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    moved.push(name);
  }
  for (const [i, name] of secrets.entries()) {
    const temporary = path.join(newDir, `${name}.${process.pid}.tmp`);
    await writeFile(temporary, await encrypt(texts[i]), { mode: 0o600 });
    await rename(temporary, path.join(newDir, name));
    moved.push(name);
  }
  await rename(oldDir, `${oldDir}.migrated`);
  return moved;
}
