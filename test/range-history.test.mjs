import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RangeHistory } from '../src/range-history.mjs';

const MIN = 60000;
const day = '2026-12-04';
const at = (h, m = 0) => new Date(2026, 11, 4, h, m).getTime();
const END = at(23, 59);

async function history(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-ranges-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, h: new RangeHistory({ directory: dir }) };
}

test('ranges are written when they change or every 5 minutes, and read back as merged bands', async t => {
  const { h } = await history(t);
  assert.equal(await h.record(42, {}, at(7)), false, 'nothing to say without any range');
  assert.equal(await h.record(42, { 1: { min: 19, max: 21 } }, at(8)), true);
  assert.equal(await h.record(42, { 1: { min: 19, max: 21 } }, at(8, 1)), false, 'same ranges within 5 minutes');
  assert.equal(await h.record(42, { 1: { min: 19, max: 21 } }, at(8, 5)), true);
  assert.equal(await h.record(42, { 1: { min: 19.5, max: 20.5 }, 2: { min: 17, max: 18 } }, at(8, 7)), true);
  assert.equal(await h.record(42, {}, at(8, 9)), true, 'the end of the ranges is written');
  assert.equal(await h.record(42, {}, at(8, 20)), false);
  assert.deepEqual(await h.day(42, day, END), {
    1: [{ from: at(8), to: at(8, 7), min: 19, max: 21 }, { from: at(8, 7), to: at(8, 9), min: 19.5, max: 20.5 }],
    2: [{ from: at(8, 7), to: at(8, 9), min: 17, max: 18 }],
  });
});

test('a band stops at its hold time, at the end of the day and at now', async t => {
  const { h } = await history(t);
  await h.record(42, { 1: { min: 19, max: 21 } }, at(8), 5 * MIN);
  await h.record(42, { 1: { min: 19, max: 21 } }, at(9), 5 * MIN);
  assert.deepEqual((await h.day(42, day, END))[1], [{ from: at(8), to: at(8, 5), min: 19, max: 21 },
    { from: at(9), to: at(9, 5), min: 19, max: 21 }], 'Tado° Manager stopped between both');
  assert.deepEqual((await h.day(42, day, at(9, 2)))[1].at(-1).to, at(9, 2), 'never beyond now');
  await h.record(42, { 1: { min: 19, max: 21 } }, at(23, 58), 60 * MIN);
  assert.equal((await h.day(42, day, at(23, 59) + 10 * MIN))[1].at(-1).to, new Date(2026, 11, 5).getTime());
});

test('bad lines and values are ignored; an unknown day is empty', async t => {
  const { dir, h } = await history(t);
  await h.record(42, { 1: { min: 21, max: 19 }, x: { min: 1, max: 2 }, 2: { min: 18, max: 19 } }, at(8));
  await appendFile(path.join(dir, `42-${day}.jsonl`), 'not json\n{"at":1}\n');
  const line = JSON.parse((await readFile(path.join(dir, `42-${day}.jsonl`), 'utf8')).split('\n')[0]);
  assert.deepEqual(line.r, [{ i: 2, lo: 18, hi: 19 }]);
  assert.deepEqual(Object.keys(await h.day(42, day, END)), ['2']);
  assert.deepEqual(await h.day(42, '2026-12-05', END), {});
  await assert.rejects(h.day(42, '../x'), { code: 'INVALID_DATE' });
});
