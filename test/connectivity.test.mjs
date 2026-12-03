import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalPeriod, Monitor } from '../src/connectivity.mjs';
import { Journal, changesSince } from '../src/journal.mjs';
import { Autopilot, DEFAULTS, SettingsFile } from '../src/autopilot.mjs';

test('the monitor goes offline only after 3 failures in a row and back online at the first success', async () => {
  const answers = [true, false, false, true, false, false, false, true];
  const events = [];
  const monitor = new Monitor({ probe: async () => answers.shift() });
  monitor.on('change', e => events.push(e.online));
  for (let i = 0; i < 8; i++) await monitor.check();
  assert.deepEqual(events, [true, false, true]);
  assert.equal(monitor.online, true);
  // A probe that throws counts as a failure; checks never run twice at once.
  const crash = new Monitor({ probe: async () => { throw new Error('boom'); }, failures: 1 });
  assert.equal(await crash.check(), false);
});

test('a local period opens, ends, adds up two cuts until reconciled, and is cleared', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-period-'));
  try {
    const period = new LocalPeriod({ file: path.join(dir, 'p.json') });
    assert.equal(await period.get(), null);
    await period.begin(1000, 'outage');
    await period.end(2000);
    await period.begin(3000, 'local');
    assert.deepEqual(await period.get(), { since: 1000, until: null, cause: 'outage' });
    await period.end(4000);
    await period.end(5000);
    assert.equal((await period.get()).until, 4000, 'an ended period keeps its end');
    await period.clear();
    assert.equal(await period.get(), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('reconciliation sums the journal of the period room by room, with the last setting and failures', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-rec-'));
  try {
    let now = 1000;
    const journal = new Journal({ file: path.join(dir, 'j.jsonl'), now: () => now });
    await journal.add({ home: 42, room: 1, name: 'Salon', reason: 'manuel', power: 'ON', celsius: 22 });
    now = 2000; await journal.add({ home: 42, room: 1, name: 'Salon', reason: 'programme', power: 'ON', celsius: 19 });
    now = 2500; await journal.add({ home: 42, room: 2, name: 'Bureau', reason: 'fenetre', power: 'OFF', ok: false, error: 'LOCAL_WRITE_FAILED' });
    now = 9000; await journal.add({ home: 42, room: 3, name: 'Cuisine', reason: 'manuel', power: 'ON', celsius: 20 });
    const rooms = await changesSince(journal, 1500, 5000);
    assert.deepEqual(rooms.map(r => [r.name, r.count, r.failed, r.last.power, r.last.celsius]),
      [['Bureau', 1, 1, 'OFF', null], ['Salon', 1, 0, 'ON', 19]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('during a cut with the relay on, the autopilot drives even though local driving is off', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-relay-'));
  try {
    const writes = [];
    const room = { id: 1, name: 'Salon', controllable: true, scale: { min: 5, max: 25, step: 0.1 }, current: 19, power: 'ON', target: 18,
      heating: false, program: { power: 'ON', celsius: 20, from: '06:00', until: '22:00', dayType: 'MONDAY_TO_FRIDAY' } };
    const local = { connected: true, async homes() { return [{ id: 42 }]; }, async snapshot() { return [{ ...room }]; },
      async setRoom(h, id, want) { writes.push(want.celsius); return { power: 'ON', celsius: want.celsius }; } };
    const settings = new SettingsFile({ file: path.join(dir, 's.json') });
    await settings.save({ ...DEFAULTS, failover: true });
    const autopilot = new Autopilot({ local, journal: new Journal({ file: path.join(dir, 'j.jsonl') }), settings });
    await autopilot.load();
    await autopilot.tick();
    assert.deepEqual(writes, [], 'no cut: nothing driven');
    autopilot.outage = true;
    await autopilot.tick();
    assert.deepEqual(writes, [20]);
    assert.equal(autopilot.status().driving, true);
    // A change saved while stopped keeps the other settings.
    await autopilot.update({ away: true });
    assert.deepEqual(await settings.load(), { ...DEFAULTS, failover: true, away: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
