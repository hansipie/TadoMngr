import assert from 'node:assert/strict';
import { access, appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PowerHistory } from '../src/power-history.mjs';

const day = '2026-12-04';
const at = (h, m = 0) => new Date(2026, 11, 4, h, m).getTime();
const room = (id, heatingPower, over = {}) => ({ id, type: 'HEATING', online: true, heatingPower, ...over });

async function history(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-power-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, h: new PowerHistory({ directory: dir }) };
}

test('the power of each reading is written and read back, 0 % included', async t => {
  const { h } = await history(t);
  assert.equal(await h.record(42, [room(1, 42), room(2, 0)], at(8)), true);
  assert.equal(await h.record(42, [room(1, 42), room(2, 0)], at(8, 1)), false, 'same values within 5 minutes');
  assert.equal(await h.record(42, [room(1, 42), room(2, 0)], at(8, 5)), true);
  assert.equal(await h.record(42, [room(1, 55), room(2, 0)], at(8, 6)), true);
  assert.deepEqual(await h.day(42, day), {
    1: [[at(8), 42], [at(8, 5), 42], [at(8, 6), 55]],
    2: [[at(8), 0], [at(8, 5), 0], [at(8, 6), 0]],
  });
});

test('rooms without a current power are left out', async t => {
  const { h } = await history(t);
  const without = [room(1, 42, { online: false }), room(2, null), room(3, 10, { type: 'HOT_WATER' }), room(4, 120)];
  assert.equal(await h.record(42, without, at(8)), false);
  assert.equal(await h.record(42, [...without, room(5, 12)], at(8)), true);
  assert.deepEqual(await h.day(42, day), { 5: [[at(8), 12]] });
});

test('bad lines and values are ignored; an unknown day is empty', async t => {
  const { dir, h } = await history(t);
  await h.record(42, [room(1, 42)], at(8));
  await appendFile(path.join(dir, `42-${day}.jsonl`), `not json\n{"at":1}\n{"at":${at(7)},"r":[null,{"i":1,"p":"x"},{"i":1,"p":7}]}\n`);
  assert.deepEqual(await h.day(42, day), { 1: [[at(7), 7], [at(8), 42]] });
  assert.deepEqual(await h.day(42, '2026-12-05'), {});
  await assert.rejects(h.day(42, '../x'), { code: 'INVALID_DATE' });
});

test('days older than 400 days are removed, other files are left alone', async t => {
  const { dir, h } = await history(t);
  for (const name of ['42-2025-01-01.jsonl', `42-${day}.jsonl`, 'other.txt']) await writeFile(path.join(dir, name), '');
  await h.prune(at(12));
  await assert.rejects(access(path.join(dir, '42-2025-01-01.jsonl')));
  await access(path.join(dir, `42-${day}.jsonl`));
  await access(path.join(dir, 'other.txt'));
});
