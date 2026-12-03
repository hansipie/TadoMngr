import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Autostart, HIDDEN_FLAG, desktopEntry, execQuote, trayBitmap } from '../src/background.mjs';

test('the autostart entry starts Tado° Manager hidden, with paths quoted for the Exec key', async () => {
  assert.equal(execQuote('/opt/MyTado/tadomngr'), '/opt/MyTado/tadomngr');
  assert.equal(execQuote('/home/a b/My"Tado$'), '"/home/a b/My\\"Tado\\$"');
  assert.throws(() => execQuote('a\nb'), TypeError);
  assert.match(desktopEntry(['/x/100%/MyTado', HIDDEN_FLAG]), /^Exec="\/x\/100%%\/MyTado" --hidden$/m);
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-auto-'));
  try {
    const autostart = new Autostart({ directory: path.join(dir, 'autostart'), command: ['/opt/My Tado/tadomngr', HIDDEN_FLAG] });
    assert.equal(await autostart.enabled(), false);
    assert.equal(await autostart.set(true), true);
    const text = await readFile(path.join(dir, 'autostart', 'tadomngr.desktop'), 'utf8');
    assert.match(text, /^Exec="\/opt\/My Tado\/tadomngr" --hidden$/m);
    assert.equal((await stat(path.join(dir, 'autostart', 'tadomngr.desktop'))).mode & 0o777, 0o644);
    assert.match(text, /^Name=Tado° Manager$/m);
    // An entry written under the former name is still recognised.
    await writeFile(path.join(dir, 'autostart', 'tadomngr.desktop'), text.replace('Name=Tado° Manager', 'Name=MyTado'));
    assert.equal(await autostart.enabled(), true);
    assert.equal(await autostart.set(false), false);
    assert.equal(await autostart.set(false), false, 'removing twice is fine');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the tray picture is a 32 px disc in the state colour, transparent outside', () => {
  const pixels = trayBitmap('local');
  assert.equal(pixels.length, 32 * 32 * 4);
  const at = (x, y) => [...pixels.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
  assert.deepEqual(at(0, 0), [0, 0, 0, 0]);
  assert.deepEqual(at(16, 16), [0x30, 0x72, 0xf4, 255], 'BGRA orange at the centre');
  assert.notDeepEqual(trayBitmap('cloud'), trayBitmap('idle'));
});
