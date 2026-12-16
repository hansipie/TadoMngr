import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULTS } from '../src/autopilot.mjs';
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
  await assert.rejects(f.cloud.pilot.updateRange(42, f.room, { min: 19, max: 21 }, 'CLASSIC'), { code: 'PROGRAM_RANGE_CONFLICT' });
});
