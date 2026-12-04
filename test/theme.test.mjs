import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { THEMES, ThemeFile, validTheme } from '../src/theme.mjs';

const tempFile = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'tadomngr-theme-')), 'ui-settings.json');

test('the theme follows the system until a choice is saved, and the choice is kept', async () => {
  const file = await tempFile();
  assert.equal(await new ThemeFile({ file }).load(), 'system');
  for (const theme of THEMES) {
    assert.equal(await new ThemeFile({ file }).save(theme), theme);
    assert.equal(await new ThemeFile({ file }).load(), theme);
  }
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { theme: 'dark' });
});

test('an unknown or damaged theme falls back to the system, and is never saved', async () => {
  const file = await tempFile();
  await writeFile(file, '{"theme":"neon"}');
  assert.equal(await new ThemeFile({ file }).load(), 'system');
  await writeFile(file, 'not json');
  assert.equal(await new ThemeFile({ file }).load(), 'system');
  for (const bad of ['neon', '', null, undefined, 1, {}]) {
    assert.throws(() => validTheme(bad), { code: 'INVALID_PARAMETER' });
    await assert.rejects(new ThemeFile({ file }).save(bad), { code: 'INVALID_PARAMETER' });
  }
  assert.equal(await readFile(file, 'utf8'), 'not json');
});
