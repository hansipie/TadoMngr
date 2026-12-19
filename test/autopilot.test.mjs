import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Autopilot, DEFAULTS, SettingsFile, decide, rangeAround, safetyCelsius, validSettings } from '../src/autopilot.mjs';
import { RangeHistory } from '../src/range-history.mjs';
import { Journal } from '../src/journal.mjs';
import { LocalHistory } from '../src/local-history.mjs';
import { ProtocolError } from '../src/transport.mjs';

const MIN = 60000;
const scale = { min: 5, max: 25, step: 0.1 };
const room = (over = {}) => ({ id: 1, name: 'Salon', controllable: true, scale, current: 19, humidity: 50,
  power: 'ON', target: 18, heating: false, program: { power: 'ON', celsius: 20, from: '06:30', until: '22:00', dayType: 'MONDAY_TO_FRIDAY' }, ...over });

test('decisions follow window, frost guard, away and programme, in that order', () => {
  const settings = { ...DEFAULTS, enabled: true };
  assert.deepEqual(decide(room(), { settings, windowOpen: false }), { power: 'ON', celsius: 20, reason: 'programme' });
  assert.deepEqual(decide(room(), { settings: { ...settings, away: true }, windowOpen: false }), { power: 'ON', celsius: 16, reason: 'absence' });
  assert.deepEqual(decide(room({ program: { ...room().program, celsius: 15 } }), { settings: { ...settings, away: true }, windowOpen: false }),
    { power: 'ON', celsius: 15, reason: 'absence' });
  assert.deepEqual(decide(room(), { settings, windowOpen: true }), { power: 'OFF', celsius: null, reason: 'fenetre' });
  assert.deepEqual(decide(room({ current: 4.5 }), { settings, windowOpen: true }), { power: 'ON', celsius: 7, reason: 'hors-gel' });
  assert.deepEqual(decide(room({ program: { ...room().program, power: 'OFF', celsius: null }, current: 4 }), { settings, windowOpen: false }),
    { power: 'ON', celsius: 7, reason: 'hors-gel' });
  assert.equal(decide(room({ program: null }), { settings, windowOpen: false }), null);
  assert.deepEqual(validSettings({ enabled: 'yes', awayCelsius: 40 }), DEFAULTS);
  assert.equal(validSettings({ awayCelsius: 16.3 }).awayCelsius, 16.5);
});

function fixture(rooms) {
  const writes = [];
  let failNext = false;
  const local = { connected: true,
    async homes() { return [{ id: 42, name: 'Maison', generation: 'CLASSIC' }]; },
    async snapshot() { return rooms.map(r => ({ ...r })); },
    async setRoom(home, id, { power, celsius }, stillNeeded = () => true) {
      const r = rooms.find(x => x.id === id);
      if (!stillNeeded(r)) return null;
      writes.push([id, power, celsius]);
      if (failNext) { failNext = false; throw new ProtocolError('LOCAL_WRITE_FAILED'); }
      Object.assign(r, { power, target: power === 'ON' ? celsius : r.target });
      return { power, celsius: power === 'ON' ? celsius : null };
    } };
  return { local, writes, rooms, fail: () => { failNext = true; } };
}
async function pilot(rooms, settings = { enabled: true }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-ap-'));
  const f = fixture(rooms);
  let now = Date.parse('2026-12-04T08:00:00Z');
  const journal = new Journal({ file: path.join(dir, 'j.jsonl'), now: () => now });
  const history = new LocalHistory({ directory: path.join(dir, 'h') });
  const file = new SettingsFile({ file: path.join(dir, 's.json') });
  await file.save({ ...DEFAULTS, ...settings });
  const autopilot = new Autopilot({ local: f.local, journal, history, settings: file, now: () => now, intervalMs: 3600000 });
  autopilot.settings = await file.load();
  return { ...f, autopilot, journal, history, dir, file, advance: ms => { now += ms; }, at: () => now };
}

test('the autopilot applies the block once, leaves a manual change alone, then applies the next block', async () => {
  const p = await pilot([room()]);
  try {
    await p.autopilot.tick();
    assert.deepEqual(p.writes, [[1, 'ON', 20]]);
    await p.autopilot.tick();
    assert.equal(p.writes.length, 1, 'same decision, already applied: nothing sent');
    // A change by hand stands until the decision changes.
    p.rooms[0].target = 22; p.autopilot.noteManual(42, 1);
    p.advance(MIN); await p.autopilot.tick();
    assert.equal(p.writes.length, 1);
    p.rooms[0].program = { power: 'ON', celsius: 17, from: '22:00', until: '00:00', dayType: 'MONDAY_TO_FRIDAY' };
    p.advance(MIN); await p.autopilot.tick();
    assert.deepEqual(p.writes.at(-1), [1, 'ON', 17]);
    const entries = await p.journal.list();
    assert.deepEqual(entries.map(e => [e.reason, e.celsius, e.ok]), [['programme', 17, true], ['programme', 20, true]]);
  } finally { await rm(p.dir, { recursive: true, force: true }); }
});

test('nothing is sent while the autopilot is off; already matching rooms are not written', async () => {
  const p = await pilot([room({ target: 20 })], { enabled: false });
  try {
    await p.autopilot.tick();
    assert.equal(p.writes.length, 0);
    await p.autopilot.update({ enabled: true });
    await p.autopilot.tick();
    assert.equal(p.writes.length, 0, 'target already 20 °C');
    assert.equal(JSON.parse(await readFile(path.join(p.dir, 's.json'), 'utf8')).enabled, true);
  } finally { await rm(p.dir, { recursive: true, force: true }); }
});

test('a failed write is journaled and sent again only after 5 minutes, if the room still differs', async () => {
  const p = await pilot([room()]);
  try {
    p.fail();
    await p.autopilot.tick();
    assert.equal(p.writes.length, 1);
    const [failed] = await p.journal.list();
    assert.deepEqual([failed.ok, failed.error], [false, 'LOCAL_WRITE_FAILED']);
    p.advance(2 * MIN); await p.autopilot.tick();
    assert.equal(p.writes.length, 1, 'no retry before 5 minutes');
    p.advance(4 * MIN); await p.autopilot.tick();
    assert.equal(p.writes.length, 2);
    assert.equal(p.rooms[0].target, 20);
  } finally { await rm(p.dir, { recursive: true, force: true }); }
});

test('away caps the setpoint; an open window turns heating off for 15 minutes then the programme returns', async () => {
  const p = await pilot([room({ target: 20 })], { enabled: true, away: true, awayCelsius: 16, openWindow: true });
  try {
    await p.autopilot.tick();
    assert.deepEqual(p.writes, [[1, 'ON', 16]]);
    await p.autopilot.update({ away: false });
    await p.autopilot.tick();
    assert.deepEqual(p.writes.at(-1), [1, 'ON', 20]);
    // Sharp drop within 10 minutes while heating.
    p.advance(4 * MIN); p.rooms[0].current = 17.2; await p.autopilot.tick();
    assert.deepEqual(p.writes.at(-1), [1, 'OFF', null]);
    assert.equal(p.autopilot.status().windows.length, 1);
    p.advance(10 * MIN); await p.autopilot.tick();
    assert.equal(p.writes.at(-1)[1], 'OFF', 'still within the 15 minutes');
    p.advance(6 * MIN); await p.autopilot.tick();
    assert.deepEqual(p.writes.at(-1), [1, 'ON', 20]);
    const reasons = (await p.journal.list()).map(e => e.reason).reverse();
    assert.deepEqual(reasons, ['absence', 'programme', 'fenetre', 'programme']);
  } finally { await rm(p.dir, { recursive: true, force: true }); }
});

test('temperature ranges work independently of schedules and hold each phase between thresholds', async t => {
  const p = await pilot([
    room({ program: null, current: 20, power: 'OFF' }),
    room({ id: 2, current: 19, power: 'OFF' }),
  ], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await Promise.all([
    p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 }),
    p.autopilot.updateRange(42, p.rooms[1], { min: 20, max: 22 }),
  ]);
  assert.deepEqual((await p.file.load()).ranges, {
    '42:1': { min: 19, max: 21 }, '42:2': { min: 20, max: 22 },
  });
  await p.autopilot.tick();
  // Room 1 sits between its thresholds with the heat off: the idle phase, held by the safety setpoint.
  assert.deepEqual(p.writes, [[1, 'ON', 18.5], [2, 'ON', 22]]);
  for (const current of [19, 20, 20.9, 21, 20, 19.1, 19]) {
    p.rooms[0].current = current;
    p.advance(MIN);
    await p.autopilot.tick();
  }
  assert.deepEqual(p.writes, [[1, 'ON', 18.5], [2, 'ON', 22], [1, 'ON', 21], [1, 'ON', 18.5], [1, 'ON', 21]]);
  assert.equal((await p.journal.list({ limit: 1 }))[0].reason, 'seuils');
  p.rooms[0].target = 18;
  await p.autopilot.tick();
  assert.deepEqual(p.writes.at(-1), [1, 'ON', 21], 'restore an expired HomeKit command');
  await p.autopilot.updateRange(42, p.rooms[0], null);
  const writes = p.writes.length;
  await p.autopilot.tick();
  assert.equal(p.writes.length, writes, 'leave the setting in place when programme control is disabled');
  await p.autopilot.update({ enabled: true });
  await p.autopilot.updateRange(42, p.rooms[1], null);
  await p.autopilot.tick();
  assert.deepEqual(p.writes.at(-1), [2, 'ON', 20], 'resume the current copied block');
});

test('a range respects manual control until the next phase and still applies window and frost protection', async t => {
  const p = await pilot([room({ current: 20, target: 21 })], { openWindow: true });
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  p.autopilot.noteManual(42, 1);
  p.rooms[0].target = 23;
  p.rooms[0].current = 20.5;
  await p.autopilot.tick();
  assert.deepEqual(p.writes, []);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'manual');
  p.rooms[0].current = 21;
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 18.5]]);
  p.advance(11 * MIN);
  p.rooms[0].current = 19;
  await p.autopilot.tick();
  p.advance(MIN);
  p.rooms[0].current = 17.4;
  await p.autopilot.tick();
  assert.deepEqual(p.writes.at(-1), [1, 'OFF', null]);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'window');
  p.rooms[0].current = 4;
  await p.autopilot.tick();
  assert.deepEqual(p.writes.at(-1), [1, 'ON', 7]);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'frost');
  p.advance(15 * MIN);
  p.rooms[0].current = 19.5;
  await p.autopilot.tick();
  assert.deepEqual(p.writes.at(-1), [1, 'ON', 21]);
});

test('a manual command that keeps the room from the other threshold ends after 2 hours', async t => {
  for (const [manual, start, held, expected] of [
    [{ power: 'OFF' }, 20, 12, [1, 'ON', 21]],
    [{ power: 'ON', target: 24 }, 22, 24, [1, 'ON', 18.5]],
  ]) {
    const p = await pilot([room({ current: start, target: 21, program: null })], {});
    t.after(() => rm(p.dir, { recursive: true, force: true }));
    await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
    await p.autopilot.tick();
    const writes = p.writes.length;
    Object.assign(p.rooms[0], manual);
    p.autopilot.noteManual(42, 1);
    p.rooms[0].current = held;
    p.advance(119 * MIN); await p.autopilot.tick();
    assert.equal(p.writes.length, writes);
    assert.equal(p.autopilot.status().rangeStates['42:1'], 'manual');
    p.advance(MIN); await p.autopilot.tick();
    assert.deepEqual(p.writes.slice(writes), [expected]);
  }
});

test('an open-window pause replaces the manual command and the range resumes afterwards', async t => {
  const p = await pilot([room({ current: 20, target: 21, program: null })], { openWindow: true });
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  p.rooms[0].target = 22;
  p.autopilot.noteManual(42, 1);
  p.advance(MIN); await p.autopilot.tick();
  assert.deepEqual(p.writes, []);
  p.rooms[0].current = 18.4;
  p.advance(MIN); await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'OFF', null]]);
  p.advance(16 * MIN); await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'OFF', null], [1, 'ON', 21]]);
});

test('past the upper threshold a range sets a safety setpoint below the lower one, on the step, capped when away', async t => {
  assert.equal(safetyCelsius({ min: 19, max: 21 }, scale), 18.5);
  assert.equal(safetyCelsius({ min: 19.3, max: 20.3 }, { min: 5, max: 25, step: 0.5 }), 18.5, 'rounded down, never up');
  assert.equal(safetyCelsius({ min: 5.2, max: 6 }, scale), 5, 'not below the lowest setpoint');
  assert.equal(safetyCelsius({ min: 19, max: 21 }, scale, { away: true, awayCelsius: 16 }), 16);
  const p = await pilot([room({ current: 21.2, power: 'ON', target: 21, program: null })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 18.5]]);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'idle');
  // After a restart, a setpoint below the lower threshold is recognised as the idle phase.
  const q = await pilot([room({ current: 20, power: 'ON', target: 18.5, program: null })], {});
  t.after(() => rm(q.dir, { recursive: true, force: true }));
  await q.autopilot.updateRange(42, q.rooms[0], { min: 19, max: 21 });
  await q.autopilot.tick();
  assert.deepEqual(q.writes, []);
  assert.equal(q.autopilot.status().rangeStates['42:1'], 'idle');
});

test('each pass records the ranges applied, and their end', async t => {
  const p = await pilot([room({ current: 20, program: null })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  const records = [];
  p.autopilot.rangeHistory = { record: async (...args) => { records.push(args); } };
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  await p.autopilot.updateRange(42, p.rooms[0], null);
  p.advance(MIN);
  await p.autopilot.tick();
  assert.deepEqual(records.map(([home, ranges, , hold]) => [home, ranges, hold]),
    [[42, { 1: { min: 19, max: 21 } }, 7 * MIN], [42, {}, 7 * MIN]]);
});

test('without the safety setpoint option, past the upper threshold a range switches the heat off', async t => {
  assert.equal(validSettings({}).safetySetpoint, true, 'on by default');
  assert.equal(validSettings({ safetySetpoint: false }).safetySetpoint, false);
  const p = await pilot([room({ current: 21.2, power: 'ON', target: 21, program: null })], { safetySetpoint: false });
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'OFF', null]]);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'idle');
});

test('a range follows the delta of its room around the temperature of the card', async t => {
  const p = await pilot([room({ current: 20, target: 21, program: null })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  assert.equal(p.autopilot.delta(42, 1), 0.5);
  await p.autopilot.updateRange(42, p.rooms[0], rangeAround(20.3, p.autopilot.delta(42, 1)));
  assert.deepEqual((await p.file.load()).ranges['42:1'], { min: 19.8, max: 20.8 });
  await p.autopilot.updateDelta(42, 1, 0.2);
  assert.deepEqual((await p.file.load()).ranges['42:1'], { min: 20.1, max: 20.5 });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 20.5]]);
  assert.deepEqual(p.autopilot.sent(42, 1), { power: 'ON', celsius: 20.5 });
  await p.autopilot.updateRange(42, p.rooms[0], null);
  await p.autopilot.updateDelta(42, 1, 1);
  const saved = await p.file.load();
  assert.deepEqual([saved.ranges, saved.deltas], [{}, { '42:1': 1 }], 'the delta alone turns nothing on');
  for (const delta of [0, -1, 0.25, 6, NaN, null]) assert.throws(() => p.autopilot.updateDelta(42, 1, delta), { code: 'INVALID_PARAMETER' });
  assert.deepEqual(validSettings({ deltas: { '42:1': 0.3, '42:2': 9, x: 1 } }).deltas, { '42:1': 0.3 });
});

test('away caps a range, ends a manual hold and gives the range back on return', async t => {
  const p = await pilot([room({ current: 19, target: 21, program: null })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  p.rooms[0].target = 23;
  p.autopilot.noteManual(42, 1);
  await p.autopilot.tick();
  assert.deepEqual(p.writes, []);
  await p.autopilot.update({ away: true });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 16]]);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'away');
  await p.autopilot.update({ away: false });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 16], [1, 'ON', 21]]);
});

test('ranges validate thermostat constraints, wait for a usable reading and retry failed writes', async t => {
  const p = await pilot([room({ current: null, power: 'OFF' })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  for (const [min, max] of [[21, 21], [19, 18], [4, 21], [19, 25.1], [19, 21.05], [null, 21]]) {
    assert.throws(() => p.autopilot.updateRange(42, p.rooms[0], { min, max }), { code: 'INVALID_TEMPERATURE_RANGE' });
  }
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.tick();
  assert.deepEqual(p.writes, []);
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'waiting');
  p.rooms[0].current = 18;
  p.fail();
  await p.autopilot.tick();
  assert.equal(p.autopilot.status().rangeStates['42:1'], 'retry');
  p.advance(4 * MIN);
  await p.autopilot.tick();
  assert.equal(p.writes.length, 1);
  p.advance(MIN);
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 21], [1, 'ON', 21]]);
  assert.equal(p.rooms[0].target, 21);
});

test('local takeover uses saved ranges and rejects an unmapped thermostat with a reused accessory id', async t => {
  const p = await pilot([room({ current: 18, power: 'OFF', program: null, devices: [{ serial: 'thermostat-1' }] })], { failover: true });
  t.after(() => { p.autopilot.stop(); return rm(p.dir, { recursive: true, force: true }); });
  p.local.homes = async () => [{ id: 0 }];
  await p.autopilot.updateRange(0, p.rooms[0], { min: 19, max: 21 });
  p.autopilot.outage = true;
  p.rooms[0].devices = [{ serial: 'thermostat-2' }];
  await p.autopilot.start();
  assert.deepEqual(p.writes, []);
  p.rooms[0].devices = [{ serial: 'thermostat-1' }];
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 21]]);

  const snapshot = p.local.snapshot;
  let release, reading;
  const entered = new Promise(resolve => { reading = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  p.local.snapshot = async () => { reading(); await waiting; return snapshot(); };
  p.rooms[0].current = 22;
  const tick = p.autopilot.tick();
  await entered;
  p.autopilot.stop();
  release();
  await tick;
  assert.deepEqual(p.writes, [[1, 'ON', 21]], 'stop cancels the rest of the pass on return to cloud');
});

test('the local history is recorded when values change and read back like a dayReport', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-hist-'));
  try {
    const history = new LocalHistory({ directory: dir });
    const t0 = new Date(2026, 11, 4, 8, 0).getTime();
    assert.equal(await history.record(42, [room()], {}, t0), true);
    assert.equal(await history.record(42, [room()], {}, t0 + MIN), false, 'unchanged within 5 minutes');
    assert.equal(await history.record(42, [room({ current: 19.4, heating: true })], { 1: { away: true } }, t0 + 2 * MIN), true);
    assert.equal(await history.record(42, [room({ power: 'OFF', current: null })], { 1: { window: true } }, t0 + 4 * MIN), true);
    const [day] = await history.day(42, '2026-12-04', [{ id: 1, name: 'Salon' }]);
    assert.deepEqual(day.temperature, [[t0, 19], [t0 + 2 * MIN, 19.4]]);
    assert.deepEqual(day.target.map(i => i.value), [18, 18, null]);
    assert.deepEqual(day.heat.map(i => i.value), [0, 2, 0]);
    assert.deepEqual(day.stripes.map(i => i.value), ['AWAY', 'OPEN_WINDOW_DETECTED']);
    assert.deepEqual(day.connected.map(i => [i.value, i.to - i.from]), [[false, 15 * MIN]]);
    assert.equal(day.hoursInDay, 24);
    assert.deepEqual(await history.day(42, '2026-12-05', [{ id: 1, name: 'Salon' }]).then(r => r[0].temperature), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the journal keeps only known reasons and lists the most recent first, optionally since a moment', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-journal-'));
  try {
    let now = 1000;
    const journal = new Journal({ file: path.join(dir, 'j.jsonl'), now: () => now });
    await journal.add({ home: 42, room: 1, name: 'Salon', reason: 'manuel', power: 'ON', celsius: 21 });
    now = 2000;
    await journal.add({ home: 42, room: 1, name: 'Salon', reason: 'programme', power: 'OFF', celsius: 21 });
    await assert.rejects(journal.add({ home: 42, room: 1, reason: 'reboot', power: 'ON' }), TypeError);
    const reread = new Journal({ file: path.join(dir, 'j.jsonl') });
    assert.deepEqual((await reread.list()).map(e => [e.at, e.reason, e.celsius]), [[2000, 'programme', null], [1000, 'manuel', 21]]);
    assert.equal((await reread.list({ since: 1500 })).length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('over HomeKit, a range with an end gives the room back to its programme, once', async t => {
  const p = await pilot([room({ current: 18, target: 18 }), room({ id: 2, current: 18, target: 18 })], { enabled: false });
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  const resumed = [];
  let fail = true;
  p.local.resumeRoom = async (home, id, celsius) => {
    if (fail) { fail = false; throw new ProtocolError('LOCAL_WRITE_FAILED'); }
    resumed.push([home, id, celsius]);
    p.rooms[0].target = 20;
    return { power: 'ON', celsius: 20 };
  };
  const until = p.at() + 30 * MIN;
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21, until });
  await p.autopilot.updateRange(42, p.rooms[1], { min: 19, max: 21, until });
  assert.equal((await p.file.load()).ranges['42:1'].until, until, 'kept across a restart');
  await p.autopilot.tick();
  assert.deepEqual(p.writes, [[1, 'ON', 21], [2, 'ON', 21]]);
  p.rooms[1].target = 23; // Changed elsewhere: left alone at the end.
  p.advance(30 * MIN);
  assert.equal(p.autopilot.driving, false);
  await p.autopilot.tick();
  assert.deepEqual([resumed, Object.keys(p.autopilot.settings.ranges)], [[], ['42:1']], 'a failed write is tried again');
  p.advance(6 * MIN); await p.autopilot.tick(); await p.autopilot.tick();
  assert.deepEqual([resumed, p.autopilot.settings.ranges, p.writes.length], [[[42, 1, 20]], {}, 2]);
});

test('with the copied programmes on, the block in force follows the end of a range', async t => {
  const p = await pilot([room({ current: 18 })]);
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  p.local.resumeRoom = async () => { throw new Error('not needed'); };
  await p.autopilot.updateRange(42, p.rooms[0], { min: 21, max: 23, until: p.at() + 30 * MIN });
  await p.autopilot.tick();
  p.advance(31 * MIN); await p.autopilot.tick();
  assert.deepEqual([p.writes, p.autopilot.settings.ranges], [[[1, 'ON', 23], [1, 'ON', 20]], {}]);
});

test('over HomeKit, a fixed temperature is held for its duration, unless someone changes it', async t => {
  const p = await pilot([room({ target: 22 }), room({ id: 2, target: 22 }), room({ id: 3, target: 22, program: null, resume: false })], { enabled: false });
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  const resumed = [];
  p.local.resumeRoom = async (home, id) => { resumed.push(id); p.rooms.find(r => r.id === id).target = 20; return { power: 'ON', celsius: 20 }; };
  const until = p.at() + 60 * MIN;
  for (const r of p.rooms) await p.autopilot.updateFixed(42, r, { power: 'ON', celsius: 22, until });
  assert.equal((await p.file.load()).fixed['42:1'].until, until, 'kept across a restart');
  await p.autopilot.tick();
  assert.equal(p.writes.length, 0, 'already applied by the command');
  // tado° ends the first by its own setting (the programme is at 20); someone turns the second to 18.
  p.rooms[0].target = 20; p.rooms[1].target = 18; p.rooms[2].target = 17;
  for (let i = 0; i < 4; i++) { p.advance(MIN); await p.autopilot.tick(); }
  assert.deepEqual(p.writes, [[1, 'ON', 22], [3, 'ON', 22]]);
  assert.deepEqual(Object.keys(p.autopilot.settings.fixed), ['42:1', '42:3']);
  p.advance(60 * MIN); await p.autopilot.tick(); await p.autopilot.tick();
  assert.deepEqual([resumed, p.autopilot.settings.fixed, p.writes.length], [[1, 3], {}, 2]);
});

test('a fixed temperature goes before the copied programmes, replaces a range and ends with the cloud', async t => {
  const p = await pilot([room({ target: 22 })]);
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  await p.autopilot.updateFixed(42, p.rooms[0], { power: 'OFF', until: p.at() + 30 * MIN });
  p.rooms[0].power = 'OFF';
  assert.deepEqual(p.autopilot.settings.ranges, {});
  p.advance(5 * MIN); await p.autopilot.tick();
  assert.equal(p.writes.length, 0);
  p.advance(30 * MIN); await p.autopilot.tick();
  assert.deepEqual([p.writes, p.autopilot.settings.fixed], [[[1, 'ON', 20]], {}]);
  await p.autopilot.updateFixed(42, p.rooms[0], { power: 'ON', celsius: 22 });
  await p.autopilot.updateRange(42, p.rooms[0], { min: 19, max: 21 });
  assert.deepEqual(p.autopilot.settings.fixed, {});
  await p.autopilot.updateFixed(42, p.rooms[0], { power: 'ON', celsius: 22 });
  await p.autopilot.clearFixed();
  assert.deepEqual((await p.file.load()).fixed, {});
});

test('a range held for a while is recorded as one band, even when the passes drift', async t => {
  const p = await pilot([room({ current: 20, program: null })], {});
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  const history = new RangeHistory({ directory: path.join(p.dir, 'ranges') });
  const base = new Date(2026, 11, 4, 12).getTime();
  for (let i = 0; i <= 12; i++) {
    await history.record(42, { 1: { min: 19, max: 21 } }, base + i * MIN + (i ? 0 : 40), p.autopilot.rangeHoldMs);
  }
  assert.deepEqual((await history.day(42, '2026-12-04', base + 12 * MIN))[1],
    [{ from: base + 40, to: base + 12 * MIN, min: 19, max: 21 }]);
});
