import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { migrateLegacy } from '../src/migration.mjs';
import { Autostart, HIDDEN_FLAG } from '../src/background.mjs';

const exists = p => stat(p).then(() => true, () => false);
// Stand-ins for the two keyring entries: "old:" under the former name, "new:" under the current one.
const decrypt = async files => Promise.all(files.map(async f => (await readFile(f, 'utf8')).replace(/^old:/, '')));
const encrypt = text => Buffer.from('new:' + text);

async function legacyFolder(root) {
  const oldDir = path.join(root, 'mytado');
  await mkdir(path.join(oldDir, 'local-history'), { recursive: true });
  await writeFile(path.join(oldDir, 'homekit-pairing.bin'), 'old:{"pairing":1}');
  await writeFile(path.join(oldDir, 'tado-session.bin'), 'old:{"refresh":"r"}');
  await writeFile(path.join(oldDir, 'local-journal.jsonl'), '{"a":1}\n');
  await writeFile(path.join(oldDir, 'local-autopilot.json'), '{"failover":true}');
  await writeFile(path.join(oldDir, 'local-history', '42-2026-12-03.jsonl'), '{"at":1}\n');
  await writeFile(path.join(oldDir, 'Preferences'), 'chromium state, left behind');
  return oldDir;
}

test('data of the former name is taken over once: secrets re-encrypted, files copied, old folder set aside', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tadomngr-migrate-'));
  try {
    const oldDir = await legacyFolder(root), newDir = path.join(root, 'tadomngr');
    const moved = await migrateLegacy({ oldDir, newDir, decrypt, encrypt });
    assert.deepEqual(moved.sort(), ['homekit-pairing.bin', 'local-autopilot.json', 'local-history', 'local-journal.jsonl', 'tado-session.bin']);
    assert.equal(await readFile(path.join(newDir, 'homekit-pairing.bin'), 'utf8'), 'new:{"pairing":1}');
    assert.equal(await readFile(path.join(newDir, 'tado-session.bin'), 'utf8'), 'new:{"refresh":"r"}');
    assert.equal((await stat(path.join(newDir, 'homekit-pairing.bin'))).mode & 0o777, 0o600);
    assert.equal(await readFile(path.join(newDir, 'local-history', '42-2026-12-03.jsonl'), 'utf8'), '{"at":1}\n');
    assert.equal(await exists(path.join(newDir, 'Preferences')), false);
    assert.equal(await exists(oldDir), false);
    assert.ok(await exists(oldDir + '.migrated'));
    assert.ok(!(await readdir(newDir)).some(n => n.endsWith('.tmp')));
    // Done once: nothing left to take over.
    assert.equal(await migrateLegacy({ oldDir, newDir, decrypt, encrypt }), 'none');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a failed decryption leaves everything as it was, and files already in the new folder are never overwritten', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tadomngr-migrate-'));
  try {
    const oldDir = await legacyFolder(root), newDir = path.join(root, 'tadomngr');
    await assert.rejects(migrateLegacy({ oldDir, newDir, decrypt: async () => { throw new Error('keyring'); }, encrypt }));
    await assert.rejects(migrateLegacy({ oldDir, newDir, decrypt: async files => files.map(() => ''), encrypt }));
    assert.ok(await exists(path.join(oldDir, 'homekit-pairing.bin')));
    assert.equal(await exists(path.join(newDir, 'homekit-pairing.bin')), false);
    await mkdir(newDir, { recursive: true });
    await writeFile(path.join(newDir, 'tado-session.bin'), 'new:{"refresh":"fresh"}');
    await writeFile(path.join(newDir, 'local-journal.jsonl'), 'kept\n');
    const asked = [];
    await migrateLegacy({ oldDir, newDir, decrypt: async files => { asked.push(...files.map(f => path.basename(f))); return decrypt(files); }, encrypt });
    assert.deepEqual(asked, ['homekit-pairing.bin']);
    assert.equal(await readFile(path.join(newDir, 'tado-session.bin'), 'utf8'), 'new:{"refresh":"fresh"}');
    assert.equal(await readFile(path.join(newDir, 'local-journal.jsonl'), 'utf8'), 'kept\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the autostart entry of the former name is replaced by the current one; a foreign file is left alone', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-adopt-'));
  try {
    const autostart = new Autostart({ directory: dir, command: ['/opt/tadomngr/tadomngr', HIDDEN_FLAG] });
    const legacy = path.join(dir, 'mytado.desktop');
    assert.equal(await autostart.adopt(legacy), false);
    await writeFile(legacy, '[Desktop Entry]\nName=MyTado\nExec=/old/path --hidden\n');
    assert.equal(await autostart.adopt(legacy), true);
    assert.equal(await exists(legacy), false);
    assert.equal(await autostart.enabled(), true);
    assert.match(await readFile(path.join(dir, 'tadomngr.desktop'), 'utf8'), /^Exec=\/opt\/tadomngr\/tadomngr --hidden$/m);
    await writeFile(legacy, '[Desktop Entry]\nName=Something else\n');
    assert.equal(await autostart.adopt(legacy), false);
    assert.ok(await exists(legacy));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
