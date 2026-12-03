import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Autopilot, DEFAULTS, SettingsFile, decide, validSettings } from '../src/autopilot.mjs';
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
    async setRoom(home, id, { power, celsius }) {
      writes.push([id, power, celsius]);
      if (failNext) { failNext = false; throw new ProtocolError('LOCAL_WRITE_FAILED'); }
      const r = rooms.find(x => x.id === id);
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
