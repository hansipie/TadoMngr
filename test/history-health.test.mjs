import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalHistory } from '../src/local-history.mjs';
import { PowerHistory } from '../src/power-history.mjs';
import { RangeHistory } from '../src/range-history.mjs';

const DAY = '2026-12-04', at = new Date(2026, 11, 4, 8).getTime();
const room = { id: 1, name: 'Salon', current: 20, humidity: 50, power: 'ON', target: 21, heating: true };
const stores = {
  local: { make: directory => new LocalHistory({ directory }), record: (h, when) => h.record(42, [room], {}, when),
    count: async h => (await h.day(42, DAY, [room]))[0].temperature.length },
  ranges: { make: directory => new RangeHistory({ directory }), record: (h, when) => h.record(42, { 1: { min: 19, max: 21 } }, when),
    count: async h => ((await h.day(42, DAY, at + 3600000))[1] ?? []).length },
  power: { make: directory => new PowerHistory({ directory }),
    record: (h, when) => h.record(42, [{ id: 1, type: 'HEATING', online: true, heatingPower: 42 }], when),
    count: async h => ((await h.day(42, DAY))[1] ?? []).length },
};

for (const [name, { make, record, count }] of Object.entries(stores)) {
  test(`${name}: a failed write is reported, tried again at the next pass, then cleared`, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-health-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const directory = path.join(dir, 'store'), h = make(directory);
    await writeFile(directory, 'a file where the directory should be');
    await assert.rejects(record(h, at));
    assert.match(h.health.status(DAY).write, /^E[A-Z]+$/);
    await rm(directory);
    assert.equal(await record(h, at + 60000), true, 'not held back for 5 minutes');
    assert.equal(h.health.status(DAY).write, null);
    assert.equal(await count(h), 1);
  });

  test(`${name}: an unreadable day is reported, a day without a file is not`, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'tadomngr-health-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const h = make(directory), file = path.join(directory, `42-${DAY}.jsonl`);
    assert.equal(await count(h), 0);
    assert.equal(h.health.status(DAY).read, null);
    await mkdir(file);
    assert.equal(await count(h), 0, 'the rest of the page still shows');
    assert.equal(h.health.status(DAY).read, 'EISDIR');
    assert.equal(h.health.status('2026-12-03').read, null, 'another day is not concerned');
    await rm(file, { recursive: true });
    await count(h);
    assert.equal(h.health.status(DAY).read, null);
  });
}

test('a failed range write is forgotten once there is no range left to write', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-health-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = path.join(dir, 'store'), h = stores.ranges.make(directory);
  await writeFile(directory, '');
  await assert.rejects(stores.ranges.record(h, at));
  await h.record(42, {}, at + 60000);
  assert.equal(h.health.status(DAY).write, null);
});
