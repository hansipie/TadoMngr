import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULTS, validSettings } from '../src/autopilot.mjs';
import { CloudRanges } from '../src/cloud-ranges.mjs';
import { Quota } from '../src/quota.mjs';

const MIN = 60000;
const api = 'https://my.tado.com/';
const scale = { min: 5, max: 30, step: 0.1 };

function fixture() {
  let now = 0, connected = true, saved = DEFAULTS;
  const reads = [], writes = [], entries = [], presence = { away: false, reads: 0 };
  const bridge = { source: null, updatedAt: 0, rooms: [] };
  const room = { id: 7, name: 'Salon', type: 'HEATING', controllable: true, current: 19, power: 'OFF', scale };
  const quota = new Quota({ now: () => now });
  const client = {
    cost: () => ({ requests: 1, atLeast: false }),
    async rangeSnapshot(home, generation) {
      reads.push([home, generation]);
      quota.record(api);
      return [{ ...room }];
    },
    async command(home, generation, id, order, stillNeeded) {
      if (!stillNeeded()) return;
      writes.push([home, generation, id, order]);
      quota.record(api);
      if (order.action === 'resume') { Object.assign(room, { manual: false, until: null, target: 16 }); return; }
      Object.assign(room, { power: order.power, target: order.temperature, manual: true, until: now + order.seconds * 1000 });
    },
  };
  client.away = async () => { presence.reads++; quota.record(api); return presence.away; };
  const cloud = new CloudRanges({ bridge: () => bridge, client, quota, connected: () => connected, homeIds: async () => [42, 43],
    settings: { async load() { return saved; }, async save(value) { saved = value; return value; } },
    journal: { async add(entry) { entries.push(entry); } }, now: () => now });
  const observe = (remaining, limit, seconds) => quota.observe(api,
    seconds === undefined ? 200 : 429,
    new Headers({ ratelimit: `"perday";r=${remaining}${seconds === undefined ? '' : `;t=${seconds}`}`,
      'ratelimit-policy': `"perday";q=${limit}` }), seconds);
  const feed = current => Object.assign(bridge, { source: 'events', updatedAt: now, rooms: [{ id: 7, online: true, current }] });
  return { cloud, bridge, feed, presence, reads, room, writes, entries, advance: minutes => { now += minutes * MIN; },
    disconnect: () => { connected = false; }, observe };
}

for (const generation of ['CLASSIC', 'LINE_X']) {
  test(`cloud range control uses expiring commands and retains the phase on ${generation}`, async () => {
    const f = fixture();
    f.observe(1000, 1000);
    await f.cloud.tick();
    assert.deepEqual(f.reads, []);
    await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, generation);
    await f.cloud.load();
    await f.cloud.tick();
    assert.deepEqual(f.reads, [[42, generation]]);
    assert.deepEqual(f.writes[0], [42, generation, 7, { action: 'set', power: 'ON', temperature: 21, mode: 'TIMER', seconds: 5400 }]);
    f.advance(14);
    await f.cloud.tick();
    assert.equal(f.reads.length, 1);
    f.advance(1);
    f.room.current = 20;
    await f.cloud.tick();
    assert.equal(f.writes.length, 1);
    f.cloud.noteManual(42, 7);
    f.room.target = 23;
    f.advance(15);
    await f.cloud.tick();
    assert.equal(f.cloud.status().rangeStates['42:7'], 'manual');
    assert.equal(f.writes.length, 1);
    f.room.current = 21;
    f.advance(15);
    await f.cloud.tick();
    assert.deepEqual([f.writes.at(-1)[3].power, f.writes.at(-1)[3].temperature], ['ON', 18.5], 'safety setpoint, not OFF');
    f.room.current = 20;
    f.advance(75);
    await f.cloud.tick();
    assert.equal(f.writes.length, 3, 'renew the safety command before it expires');
    assert.equal(f.entries.at(-1).reason, 'seuils');
    f.disconnect();
    await f.cloud.tick({ force: true });
    assert.equal(f.writes.length, 3);
    assert.equal(f.cloud.status().running, false);
  });
}

test('a manual cloud command stops holding the range after 2 hours', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC');
  await f.cloud.tick();
  f.cloud.noteManual(42, 7);
  Object.assign(f.room, { power: 'OFF', current: 17, until: null });
  f.advance(105); await f.cloud.tick();
  assert.equal(f.writes.length, 1);
  f.advance(15); await f.cloud.tick();
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[1][3].power, 'ON');
});

test('a classic home going away ends the range command, leaves other commands alone and resumes on return', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC');
  await f.cloud.tick();
  f.room.away = true;
  f.advance(15); await f.cloud.tick();
  assert.deepEqual(f.writes.at(-1)[3], { action: 'resume' });
  assert.equal(f.entries.at(-1).reason, 'absence');
  assert.equal(f.cloud.status().rangeStates['42:7'], 'away');
  Object.assign(f.room, { manual: true, target: 20 });
  f.advance(15); await f.cloud.tick();
  assert.equal(f.writes.length, 2, 'a command made in the tado° app stays');
  f.room.away = false;
  f.cloud.presenceChanged();
  await f.cloud.tick();
  assert.equal(f.writes.length, 3);
  assert.equal(f.writes[2][3].temperature, 21);
  assert.equal(f.presence.reads, 0, 'the reading already gives the presence');
});

test('tado° X presence is read only before a command or after a change made in the app', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'LINE_X');
  await f.cloud.tick();
  assert.equal(f.presence.reads, 1);
  f.advance(15); await f.cloud.tick();
  assert.equal(f.presence.reads, 1);
  f.presence.away = true;
  f.advance(60); await f.cloud.tick();
  assert.equal(f.writes.length, 1, 'the command is not renewed');
  assert.equal(f.cloud.status().rangeStates['42:7'], 'away');
  f.cloud.presenceChanged();
  await f.cloud.tick();
  assert.deepEqual(f.writes.at(-1)[3], { action: 'resume' });
});

async function bridged(limit = 1000) {
  const f = fixture();
  f.observe(limit, limit);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC');
  f.feed(20);
  // tado° itself stays at 19 °C: only the bridge temperature moves.
  await f.cloud.tick();
  f.minute = async current => { f.advance(1); if (current !== undefined) f.feed(current); if (f.cloud.ready) await f.cloud.tick(); };
  return f;
}

test('with a bridge, ranges react within a minute and tado° is read only before the command', async () => {
  const f = await bridged();
  assert.equal(f.cloud.status().bridge, true);
  assert.equal(f.reads.length, 1);
  assert.equal(f.writes[0][3].temperature, 18.5);
  for (let i = 0; i < 10; i++) await f.minute(19.5);
  assert.equal(f.reads.length, 1);
  await f.minute(19);
  assert.deepEqual([f.reads.length, f.writes.length, f.writes.at(-1)[3].temperature], [2, 2, 21]);
  await f.minute(19.2);
  assert.deepEqual([f.reads.length, f.writes.length], [2, 2], 'the command sent is remembered');
  await f.minute(21);
  assert.deepEqual([f.reads.length, f.writes.length, f.writes.at(-1)[3].temperature], [3, 3, 18.5]);
});

test('with a bridge, a steady day costs one reading and one renewal an hour on a small quota', async () => {
  const f = await bridged(100);
  f.observe(100, 100);
  for (let i = 0; i < 600; i++) { await f.minute(20); assert.ok(f.room.until > 0); }
  assert.equal(f.reads.length, 11);
  assert.equal(f.writes.length, 11);
});

test('a silent bridge gives way to cloud readings; a manual command is read again', async () => {
  const f = await bridged();
  for (let i = 0; i < 14; i++) await f.minute();
  assert.equal(f.reads.length, 1);
  assert.equal(f.cloud.status().bridge, false);
  await f.minute();
  assert.equal(f.reads.length, 2);
  assert.equal(f.writes.at(-1)[3].power, 'ON', 'the cloud temperature is used');
  await f.minute(20);
  f.cloud.noteManual(42, 7);
  f.room.target = 23;
  await f.minute(20);
  assert.equal(f.reads.length, 3);
  assert.equal(f.writes.length, 2);
  assert.equal(f.cloud.status().rangeStates['42:7'], 'manual');
});

test('with a bridge, a departure seen before a command cancels it and gives the room back to tado°', async () => {
  const f = await bridged();
  f.room.away = true;
  await f.minute(19);
  assert.equal(f.writes.length, 1);
  assert.equal(f.cloud.status().rangeStates['42:7'], 'away');
  await f.minute(19);
  assert.deepEqual(f.writes.at(-1)[3], { action: 'resume' });
  await f.minute(19);
  assert.deepEqual([f.reads.length, f.writes.length], [2, 2]);
});

test('cloud range polling protects the manual reserve and resumes when the quota refills', async () => {
  const f = fixture();
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC');
  f.observe(11, 100);
  await f.cloud.tick();
  assert.equal(f.reads.length, 1);
  assert.equal(f.writes.length, 0, 'the read leaves exactly the manual reserve');
  assert.equal(f.entries.at(-1).error, 'QUOTA_RESERVE');
  f.advance(30);
  await f.cloud.tick();
  assert.equal(f.cloud.status().error, 'QUOTA_RESERVE');
  assert.equal(f.reads.length, 1);
  f.observe(0, 100, 60);
  await f.cloud.tick({ force: true });
  assert.equal(f.cloud.status().error, 'QUOTA_EXHAUSTED');
  f.advance(30);
  await f.cloud.tick();
  assert.equal(f.reads.length, 2);
  assert.equal(f.writes.length, 1);
  await f.cloud.pilot.updateRange(42, f.room, null);
  f.advance(90);
  await f.cloud.tick();
  assert.equal(f.reads.length, 2);
});

test('weekly cloud slots apply fixed targets or ranges and expire before handing back to tado°', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  f.room.current = 19;
  await f.cloud.pilot.updateProgram(42, f.room, { timeZone: 'UTC', slots: [
    { days: [4], start: '00:01', end: '00:20', celsius: 17, delta: null },
    { days: [4], start: '00:20', end: '01:00', celsius: 20.5, delta: 0.5 },
  ] }, 'CLASSIC');
  await f.cloud.tick();
  assert.deepEqual(f.reads, []);
  f.advance(1);
  await f.cloud.tick();
  assert.equal(f.writes[0][3].temperature, 17);
  assert.equal(f.writes[0][3].seconds, 1135);
  f.advance(15);
  await f.cloud.tick();
  assert.equal(f.writes.length, 1, 'do not renew an overlay already ending at the slot boundary');
  f.advance(4);
  Object.assign(f.room, { manual: false, until: null });
  await f.cloud.tick();
  assert.equal(f.writes[1][3].temperature, 21, 'below the new lower threshold, heat immediately on the transition');
  assert.equal(f.writes[1][3].seconds, 2395);
  f.advance(40);
  Object.assign(f.room, { manual: false, until: null });
  await f.cloud.tick();
  assert.equal(f.cloud.ready, false);
  assert.equal(f.writes.length, 2, 'no commands outside a slot, tado° handles its own schedule');
});

test('weekly cloud slots respect existing manual overrides and do nothing while away', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, { timeZone: 'UTC', slots: [
    { days: [4], start: '00:00', end: '01:00', celsius: 20, delta: null },
  ] }, 'CLASSIC');
  Object.assign(f.room, { manual: true, until: null, target: 22 });
  await f.cloud.tick();
  assert.deepEqual(f.writes, []);
  Object.assign(f.room, { manual: false, away: true });
  await f.cloud.tick({ force: true });
  assert.deepEqual(f.writes, []);
  Object.assign(f.room, { away: false });
  await f.cloud.tick({ force: true });
  assert.equal(f.writes.length, 1);
});

test('the status gives the slot setting in force until a manual command replaces it', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, { timeZone: 'UTC', slots: [
    { days: [4], start: '00:00', end: '01:00', celsius: 20, delta: null },
  ] }, 'CLASSIC');
  assert.deepEqual(f.cloud.status().slots, {});
  await f.cloud.tick();
  const { power, celsius, until } = f.cloud.status().slots['42:7'];
  assert.deepEqual([power, celsius], ['ON', 20]);
  assert.ok(until > 0 && until <= 60 * MIN);
  f.cloud.noteManual(42, 7);
  assert.deepEqual(f.cloud.status().slots, {});
});

// Weekly slots: 1 January 1970 is a Thursday (4).
const daily = (celsius, end = '06:00', delta = null, start = '00:00') => ({ timeZone: 'UTC', slots: [{ days: [4], start, end, celsius, delta }] });
// A second CloudRanges on the same tado° room, settings and lease file: the app started again.
function restartable() {
  const f = fixture();
  f.observe(1000, 1000);
  let kept = [];
  const leaseFile = { async load() { return structuredClone(kept); }, async save(leases) { kept = structuredClone([...leases]); } };
  const { client, quota, connected, homeIds, bridge, now } = f.cloud;
  const { settingsFile: settings, journal } = f.cloud.pilot;
  const start = async () => {
    const cloud = new CloudRanges({ client, quota, connected, homeIds, bridge, now, settings, journal, leaseFile });
    await cloud.load();
    return cloud;
  };
  return { ...f, start };
}

test('after a restart, the app recognises its own command: an edited schedule applies at once', async () => {
  const f = restartable();
  let cloud = await f.start();
  await cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await cloud.tick();
  f.advance(5);
  cloud = await f.start();
  await cloud.pilot.updateProgram(42, f.room, daily(22), 'CLASSIC');
  await cloud.tick({ force: true });
  assert.deepEqual(f.writes.map(w => w[3].temperature), [20, 22]);
  assert.equal(cloud.status().programStates['42:7'], 'running');
  // Changed by hand meanwhile: left alone.
  f.room.target = 18;
  cloud = await f.start();
  await cloud.tick({ force: true });
  assert.equal(f.writes.length, 2);
  assert.equal(cloud.status().programStates['42:7'], 'override');
});

test('a schedule replaces the command left by a range turned off', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 20, max: 21 }, 'CLASSIC');
  await f.cloud.tick();
  await f.cloud.pilot.updateRange(42, f.room, null);
  await f.cloud.pilot.updateProgram(42, f.room, daily(22), 'CLASSIC');
  await f.cloud.tick({ force: true });
  assert.deepEqual(f.writes.map(w => w[3].temperature), [21, 22]);
});

test('a confirmed schedule takes over a permanent manual command once, not those made later', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  Object.assign(f.room, { manual: true, until: null, power: 'ON', target: 18 });
  await f.cloud.pilot.updateProgram(42, f.room, daily(22), 'CLASSIC');
  f.cloud.takeOver('42:7');
  await f.cloud.tick({ force: true });
  assert.equal(f.writes.length, 1);
  Object.assign(f.room, { until: null, target: 18 });
  await f.cloud.tick({ force: true });
  assert.equal(f.writes.length, 1);
  assert.equal(f.cloud.status().programStates['42:7'], 'override');
});

test('a shortened slot shortens its command; a slot removed while it runs gives the room back to tado°', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await f.cloud.tick();
  await f.cloud.pilot.updateProgram(42, f.room, daily(20, '00:20'), 'CLASSIC');
  await f.cloud.tick({ force: true });
  assert.equal(f.writes.length, 2);
  assert.ok(f.writes[1][3].seconds <= 20 * 60);
  await f.cloud.pilot.updateProgram(42, f.room, null);
  await f.cloud.releaseSlot(42, 7, 'CLASSIC');
  assert.equal(f.writes[2][3].action, 'resume');
  await f.cloud.releaseSlot(42, 7, 'CLASSIC');
  assert.equal(f.writes.length, 3);
});

test('a removed schedule never cancels a command made by hand', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await f.cloud.tick();
  Object.assign(f.room, { target: 23, until: null });
  await f.cloud.pilot.updateProgram(42, f.room, null);
  await f.cloud.releaseSlot(42, 7, 'CLASSIC');
  assert.equal(f.writes.length, 1);
});

test('away releases the command of a slot edited while it runs', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await f.cloud.tick();
  await f.cloud.pilot.updateProgram(42, f.room, daily(22), 'CLASSIC');
  f.room.away = true;
  await f.cloud.tick({ force: true });
  assert.equal(f.writes.at(-1)[3].action, 'resume');
  assert.equal(f.cloud.status().programStates['42:7'], 'away');
});

test('a slot whose start failed is tried again within minutes', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  const read = f.cloud.client.rangeSnapshot;
  f.cloud.client.rangeSnapshot = async () => { throw Object.assign(new Error('x'), { code: 'NETWORK_ERROR' }); };
  await f.cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await f.cloud.tick({ force: true });
  assert.equal(f.cloud.status().programStates['42:7'], 'retry');
  f.cloud.client.rangeSnapshot = read;
  f.advance(1);
  assert.equal(f.cloud.ready, false);
  f.advance(4);
  assert.equal(f.cloud.ready, true);
  await f.cloud.tick();
  assert.equal(f.writes.length, 1);
  assert.equal(f.cloud.status().programStates['42:7'], 'running');
});

// The minute poll of the main process, with tado° ending its timed commands by itself.
async function minutes(f, n) {
  for (let i = 0; i < n; i++) {
    f.advance(1);
    if (Number.isFinite(f.room.until) && f.room.until <= f.cloud.now()) Object.assign(f.room, { manual: false, until: null, target: 16 });
    if (f.cloud.ready) await f.cloud.tick();
  }
}

test('a range with an end never outlasts it, then the room goes back to tado°', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21, until: 120 * MIN }, 'CLASSIC');
  await f.cloud.tick({ force: true });
  assert.equal(f.writes[0][3].seconds, 5400);
  await minutes(f, 119);
  assert.ok(f.room.manual && f.room.until <= 120 * MIN && f.room.until > 119 * MIN, 'held to the end');
  const sent = f.writes.length;
  await minutes(f, 30);
  assert.deepEqual([f.room.manual, f.writes.length], [false, sent]);
  assert.deepEqual(f.cloud.pilot.settings.ranges, {});
  assert.equal(f.cloud.configured, false);
});

test('a range given an earlier end shortens the command in force', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC');
  await f.cloud.tick({ force: true });
  await f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21, until: 20 * MIN }, 'CLASSIC');
  await f.cloud.pilot.updateDelta(42, 7, 1);
  assert.equal(f.cloud.pilot.settings.ranges['42:7'].until, 20 * MIN, 'a new margin keeps the end');
  await f.cloud.tick({ force: true });
  assert.ok(f.writes[1][3].seconds <= 20 * 60);
});

test('a range ended while the app was closed is dropped at the next start, without a command', async () => {
  const f = restartable();
  let cloud = await f.start();
  await cloud.pilot.updateRange(42, f.room, { min: 19, max: 21, until: 30 * MIN }, 'CLASSIC');
  await cloud.tick({ force: true });
  f.advance(45);
  Object.assign(f.room, { manual: false, until: null });
  cloud = await f.start();
  assert.equal(cloud.ready, true);
  await cloud.tick();
  assert.deepEqual([cloud.pilot.settings.ranges, f.writes.length, f.reads.length], [{}, 1, 1]);
});

test('a range goes before the schedule until its end, then the slot in force at that time applies', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, { timeZone: 'UTC', slots: [
    { days: [4], start: '00:00', end: '01:00', celsius: 17, delta: null },
    { days: [4], start: '01:00', end: '06:00', celsius: 18, delta: null },
  ] }, 'CLASSIC');
  await f.cloud.tick();
  assert.equal(f.cloud.status().programNext['42:7'], 60 * MIN);
  await f.cloud.pilot.updateRange(42, f.room, { min: 20, max: 22, until: 90 * MIN }, 'CLASSIC');
  await f.cloud.tick({ force: true });
  assert.equal(f.cloud.status().programStates['42:7'], 'replaced');
  await minutes(f, 89);
  assert.deepEqual([...new Set(f.writes.map(w => w[3].temperature))], [17, 22], 'the slot of 01:00 waits');
  await minutes(f, 2);
  assert.equal(f.writes.at(-1)[3].temperature, 18);
  assert.equal(f.cloud.status().programStates['42:7'], 'running');
});

test('a fixed temperature goes before the schedule until its end, within the same slot too', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(18), 'CLASSIC');
  await f.cloud.tick();
  f.cloud.noteManual(42, 7, { set: true });
  Object.assign(f.room, { manual: true, power: 'ON', target: 23, until: 30 * MIN });
  assert.equal(f.cloud.status().programStates['42:7'], 'override');
  const reads = f.reads.length;
  await minutes(f, 14);
  assert.deepEqual([f.writes.length, f.reads.length - reads], [1, 1], 'one reading to learn when it ends');
  await minutes(f, 17);
  assert.deepEqual([f.writes.length, f.writes.at(-1)[3].temperature], [2, 18]);
  assert.equal(f.cloud.status().programStates['42:7'], 'running');
});

test('without an end, a temperature pauses the schedule until it is resumed from the card', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(18), 'CLASSIC');
  f.cloud.noteManual(42, 7, { set: true });
  Object.assign(f.room, { manual: true, power: 'ON', target: 23, until: null });
  await minutes(f, 120);
  assert.equal(f.writes.length, 0);
  assert.equal(await f.cloud.resumeProgram(42, 7), 'running');
  assert.equal(f.writes.at(-1)[3].temperature, 18);
  // Given back to tado° on purpose: paused, and resumed the same way.
  f.cloud.noteManual(42, 7);
  Object.assign(f.room, { manual: false, until: null });
  await f.cloud.tick({ force: true });
  assert.deepEqual([f.writes.length, f.cloud.status().programStates['42:7']], [1, 'paused']);
  assert.equal(await f.cloud.resumeProgram(42, 7), 'running');
});

test('with no slot in force, the room goes back to tado° at once', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(18, '06:00', null, '05:00'), 'CLASSIC');
  await f.cloud.pilot.updateRange(42, f.room, { min: 20, max: 22 }, 'CLASSIC');
  await f.cloud.tick({ force: true });
  await f.cloud.pilot.updateRange(42, f.room, null);
  await f.cloud.resumeRoom(42, 7, 'CLASSIC');
  assert.deepEqual([f.writes.at(-1)[3].action, f.room.manual], ['resume', false]);
});

test('back to the cloud schedule: the slots are deleted, also those an earlier version kept aside', async () => {
  const f = restartable();
  let cloud = await f.start();
  await cloud.pilot.updateProgram(42, f.room, daily(20), 'CLASSIC');
  await cloud.tick();
  assert.equal(f.writes.length, 1);
  await cloud.pilot.updateProgram(42, { id: 7 }, null);
  Object.assign(f.room, { manual: false, until: null });
  cloud = await f.start();
  f.advance(24 * 60);
  await cloud.tick({ force: true });
  assert.equal(f.writes.length, 1, 'not even at the next slot');
  assert.deepEqual(cloud.pilot.settings.programs, {});
  assert.equal('programsOff' in validSettings({ programsOff: { '42:7': { ...daily(20), generation: 'CLASSIC' } } }), false);
});

// What tado° does when the whole home is put back on its schedule.
const released = f => Object.assign(f.room, { manual: false, until: null, target: 16 });

test('the whole home back on its schedules: the slot in force applies again after a manual command', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateProgram(42, f.room, daily(18), 'CLASSIC');
  await f.cloud.tick();
  f.cloud.noteManual(42, 7, { set: true });
  Object.assign(f.room, { manual: true, power: 'ON', target: 23, until: null });
  await f.cloud.tick({ force: true });
  assert.equal(f.cloud.status().programStates['42:7'], 'override');
  released(f);
  const running = await f.cloud.resumeHome(42, [7, 8]);
  assert.deepEqual([...running], [[7, { power: 'ON', celsius: 18 }]]);
  assert.deepEqual([f.writes.length, f.writes.at(-1)[3].temperature], [2, 18]);
  // A slot that was already running is sent again: tado° has just dropped its command.
  released(f);
  await f.cloud.resumeHome(42, [7]);
  assert.deepEqual([f.writes.length, f.cloud.status().programStates['42:7']], [3, 'running']);
});

test('the whole home back on its schedules: the ranges end, for this home only', async () => {
  const f = fixture();
  f.observe(1000, 1000);
  await f.cloud.pilot.updateRange(42, f.room, { min: 20, max: 22 }, 'CLASSIC');
  await f.cloud.tick({ force: true });
  await f.cloud.pilot.updateRange(43, f.room, { min: 19, max: 21 }, 'CLASSIC');
  released(f);
  const sent = f.writes.length;
  assert.equal((await f.cloud.resumeHome(42, [7])).size, 0);
  assert.deepEqual(Object.keys(f.cloud.pilot.settings.ranges), ['43:7']);
  assert.equal(f.writes.length, sent, 'no slot in force: tado° drives the room');
});
