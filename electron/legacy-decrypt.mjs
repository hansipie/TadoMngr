import { app, safeStorage } from 'electron';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY, SECRETS } from '../src/migration.mjs';

/* One-shot helper for the data migration, started by the main process with LEGACY.flag. It runs under the former
   name so that safeStorage uses the former keyring entry, decrypts the files named on stdin (only Tado° Manager's
   own secret files, in the former data folder), answers on stdout and exits. No window, no single-instance lock,
   no access to the real data folders beyond those reads. The plaintext only travels over the pipe to the parent. */
app.setName(LEGACY.name);
const scratch = mkdtempSync(path.join(os.tmpdir(), 'tadomngr-legacy-'));
app.setPath('userData', scratch);
const legacyDir = path.join(app.getPath('appData'), LEGACY.name);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
const request = new Promise(resolve => process.stdin.on('end', resolve));

app.whenReady().then(async () => {
  let answer;
  try {
    await request;
    const files = JSON.parse(input);
    if (!Array.isArray(files) || !files.every(f => typeof f === 'string' && path.dirname(f) === legacyDir
      && SECRETS.includes(path.basename(f)))) throw new Error('refused');
    if (!(await safeStorage.isAsyncEncryptionAvailable()) || safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('keyring');
    const texts = [];
    for (const f of files) texts.push((await safeStorage.decryptStringAsync(readFileSync(f))).result);
    answer = { ok: true, texts };
  } catch {
    answer = { ok: false };
  }
  process.stdout.write(JSON.stringify(answer), () => {
    rmSync(scratch, { recursive: true, force: true });
    app.exit(0);
  });
});
