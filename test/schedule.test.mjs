import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { currentBlock, homeClock, validSchedules, zoneSchedule } from '../src/schedule.mjs';
import { HAP, STATE, parseAccessories } from '../src/homekit.mjs';
import { LocalClient } from '../src/local.mjs';
import { PairingStore } from '../src/pairing-store.mjs';
import { TadoClient } from '../src/client.mjs';
import { Auth } from '../src/auth.mjs';
import { ProtocolError, Transport } from '../src/transport.mjs';

const rejectsCode = (promise, code) => assert.rejects(promise, error => error instanceof ProtocolError && error.code === code);
const throwsCode = (fn, code) => assert.throws(fn, error => error instanceof ProtocolError && error.code === code);
const raw = (dayType, start, end, celsius) => ({ dayType, start, end, geolocationOverride: false,
  setting: celsius === null ? { type: 'HEATING', power: 'OFF' } : { type: 'HEATING', power: 'ON', temperature: { celsius } } });
// Mon-Fri / Sat / Sun programme (timetable 1), as returned by timetables/1/blocks.
const threeDay = [
  raw('MONDAY_TO_FRIDAY', '00:00', '06:30', 17), raw('MONDAY_TO_FRIDAY', '06:30', '22:00', 20.5), raw('MONDAY_TO_FRIDAY', '22:00', '00:00', 17),
  raw('SATURDAY', '00:00', '08:00', 17), raw('SATURDAY', '08:00', '00:00', 21),
  raw('SUNDAY', '00:00', '09:00', null), raw('SUNDAY', '09:00', '00:00', 19),
];

test('a zone programme must cover each day of its timetable without gap or overlap', () => {
  const schedule = zoneSchedule({ timetable: { id: 1, type: 'THREE_DAY' }, blocks: threeDay,
    defaultOverlay: { terminationCondition: { type: 'NEXT_TIME_BLOCK' } } });
  assert.equal(schedule.timetable, 1);
  assert.equal(schedule.blocks.length, 7);
  assert.deepEqual(schedule.defaultOverlay, { type: 'NEXT_TIME_BLOCK', seconds: null });
  assert.deepEqual(schedule.blocks[5], { dayType: 'SUNDAY', start: '00:00', end: '09:00', power: 'OFF', celsius: null });
  // Blocks of another timetable's day types are ignored, a gap or a bad value refuses the copy.
  assert.equal(zoneSchedule({ timetable: { id: 0 }, blocks: [raw('MONDAY_TO_SUNDAY', '00:00', '00:00', 19), ...threeDay] }).blocks.length, 1);
  throwsCode(() => zoneSchedule({ timetable: { id: 1 }, blocks: threeDay.slice(1) }), 'INVALID_SCHEDULE');
  throwsCode(() => zoneSchedule({ timetable: { id: 1 }, blocks: [...threeDay, raw('SUNDAY', '10:00', '11:00', 19)] }), 'INVALID_SCHEDULE');
  throwsCode(() => zoneSchedule({ timetable: { id: 1 }, blocks: [...threeDay.slice(0, 6), raw('SUNDAY', '09:00', '00:00', 45)] }), 'INVALID_SCHEDULE');
  throwsCode(() => zoneSchedule({ timetable: { id: 9 }, blocks: threeDay }), 'INVALID_SCHEDULE');
  // A stored copy is validated again on the way back from disk.
  const stored = validSchedules({ copiedAt: 5, zones: { 7: schedule, x: schedule, 8: { timetable: 1, blocks: [] } } });
  assert.deepEqual(Object.keys(stored.zones), ['7']);
  assert.deepEqual(stored.zones[7], schedule);
});

test('the block in force is read at the home local time, weekdays and weekends included', () => {
  const schedule = zoneSchedule({ timetable: { id: 1 }, blocks: threeDay });
  // 2026-12-04 is a Friday. 05:45 UTC = 06:45 in Paris (winter, UTC+1).
  const friday = new Date('2026-12-04T05:45:00Z');
  assert.deepEqual(homeClock(friday, 'Europe/Paris'), { weekday: 5, minute: 405 });
  assert.equal(currentBlock(schedule, friday, 'Europe/Paris').celsius, 20.5);
  assert.equal(currentBlock(schedule, friday, 'UTC').celsius, 17);
  assert.equal(currentBlock(schedule, new Date('2026-12-04T23:30:00Z'), 'Europe/Paris').dayType, 'SATURDAY');
  const sunday = currentBlock(schedule, new Date('2026-12-06T07:00:00Z'), 'Europe/Paris');
  assert.deepEqual([sunday.power, sunday.end], ['OFF', '09:00']);
  assert.equal(currentBlock(null, friday, 'Europe/Paris'), null);
  assert.ok(currentBlock(schedule, friday, 'Not/AZone'), 'unknown zone falls back to the computer clock');
});

test('programme copy reads timetable, all blocks and default duration per heating room, skipping only that room on refusal', async () => {
  const urls = [], responses = [];
  const transport = new Transport({ fetchImpl: async url => { urls.push(url); return responses.shift(); } });
  const auth = new Auth(transport);
  auth.access = async () => 'token'; auth.homeIds = async () => [42];
  const client = new TadoClient(auth, transport);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  responses.push(json({ id: 42, name: 'Maison', dateTimeZone: 'Europe/Paris' }));
  await client.homes();
  responses.push(json([{ id: 1, name: 'Salon', type: 'HEATING' }, { id: 2, name: 'Bureau', type: 'HEATING' }, { id: 0, name: 'Eau', type: 'HOT_WATER' }]));
  responses.push(json({ zoneStates: { 0: {}, 1: {}, 2: {} } }));
  for (const type of ['HEATING', 'HEATING', 'HOT_WATER']) {
    responses.push(json(type === 'HOT_WATER' ? { type, canSetTemperature: false } : { type, temperatures: { celsius: { min: 5, max: 25, step: 0.1 } } }));
  }
  await client.snapshot(42, 'CLASSIC');
  assert.equal(client.zoneMap(42).timeZone, 'Europe/Paris');
  assert.deepEqual(client.cost('copy', [42]), { requests: 6, atLeast: false });
  urls.length = 0;
  responses.push(json({ id: 1, type: 'THREE_DAY' }), json(threeDay), json({ terminationCondition: { type: 'NEXT_TIME_BLOCK' } }));
  responses.push(json({}, 404));
  const copy = await client.scheduleCopy(42, 1234);
  assert.deepEqual(urls.map(u => u.replace('https://my.tado.com/api/v2', '')), [
    '/homes/42/zones/1/schedule/activeTimetable', '/homes/42/zones/1/schedule/timetables/1/blocks',
    '/homes/42/zones/1/defaultOverlay', '/homes/42/zones/2/schedule/activeTimetable']);
  assert.equal(copy.copiedAt, 1234);
  assert.deepEqual(Object.keys(copy.zones), ['1']);
  assert.deepEqual(copy.failed, [{ id: 2, name: 'Bureau', error: 'HTTP_ERROR' }]);
  // Quota exhaustion stops the copy instead of being reported per room.
  responses.push(new Response('{}', { status: 429 }));
  await rejectsCode(client.scheduleCopy(42), 'RATE_LIMITED');
});

test('the programme viewer reads one heating room in two requests, then serves it from memory a few minutes', async () => {
  const urls = [], responses = [];
  const transport = new Transport({ fetchImpl: async url => { urls.push(url); return responses.shift(); } });
  const auth = new Auth(transport);
  auth.access = async () => 'token'; auth.homeIds = async () => [42];
  const client = new TadoClient(auth, transport);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  responses.push(json({ id: 42, name: 'Maison', dateTimeZone: 'Europe/Paris' }));
  await client.homes();
  await rejectsCode(client.roomSchedule(42, 'CLASSIC', 1), 'SNAPSHOT_REQUIRED');
  responses.push(json([{ id: 1, name: 'Salon', type: 'HEATING' }, { id: 0, name: 'Eau', type: 'HOT_WATER' }]));
  responses.push(json({ zoneStates: { 0: {}, 1: {} } }));
  responses.push(json({ type: 'HEATING', temperatures: { celsius: { min: 5, max: 25, step: 0.1 } } }),
    json({ type: 'HOT_WATER', canSetTemperature: false }));
  await client.snapshot(42, 'CLASSIC');
  assert.deepEqual(client.cost('schedule', [42, 'CLASSIC', 1], new Date(1000)), { requests: 2, atLeast: false });
  urls.length = 0;
  responses.push(json({ id: 1, type: 'THREE_DAY' }), json(threeDay));
  const schedule = await client.roomSchedule(42, 'CLASSIC', 1, 1000);
  assert.deepEqual(urls.map(u => u.replace('https://my.tado.com/api/v2', '')), [
    '/homes/42/zones/1/schedule/activeTimetable', '/homes/42/zones/1/schedule/timetables/1/blocks']);
  assert.equal(schedule.timetable, 1);
  assert.equal(schedule.source, 'cloud');
  assert.equal(schedule.timeZone, 'Europe/Paris');
  assert.deepEqual([...new Set(schedule.blocks.map(b => b.dayType))], ['MONDAY_TO_FRIDAY', 'SATURDAY', 'SUNDAY']);
  // Reopened within five minutes: no request, and the quota estimate says so.
  assert.deepEqual(client.cost('schedule', [42, 'CLASSIC', 1], new Date(61000)), { requests: 0, atLeast: false });
  assert.equal(await client.roomSchedule(42, 'CLASSIC', 1, 61000), schedule);
  assert.equal(urls.length, 2);
  // Read-only and bounded: only heating rooms of an allowed classic home.
  await rejectsCode(client.roomSchedule(42, 'CLASSIC', 0), 'INVALID_RESOURCE');
  await rejectsCode(client.roomSchedule(42, 'CLASSIC', 9), 'SNAPSHOT_REQUIRED');
  await rejectsCode(client.roomSchedule(43, 'CLASSIC', 1), 'HOME_NOT_ALLOWED');
  assert.equal(urls.length, 2);
});

const cipher = { available: () => true, encrypt: t => Buffer.from(t), decrypt: d => d.toString() };
const full = short => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;
function thermostat(aid, serial, valid = [0, 1]) {
  return { aid, services: [
    { type: full('3E'), characteristics: [{ type: full('30'), iid: 2, value: serial, perms: ['pr'] }] },
    { type: full('4A'), characteristics: [
      { type: full('33'), iid: 11, value: 1, perms: ['pr', 'pw'], 'valid-values': valid },
      { type: full('11'), iid: 12, value: 19, perms: ['pr'] },
      { type: full('35'), iid: 13, value: 20, perms: ['pr', 'pw'], minValue: 5, maxValue: 25, minStep: 0.5 }] }] };
}

test('local "Programme" applies the copied block in force; without a copy it is refused when the bridge has no AUTO', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-sched-'));
  try {
    const store = new PairingStore({ file: path.join(dir, 'p.bin'), cipher });
    await store.save({ bridge: { id: 'CC:22:3D:E3:CE:F6', address: '192.168.1.20', port: 80, name: 'Bridge' },
      pairingData: { AccessoryPairingID: 'a', AccessoryLTPK: 'b', iOSDevicePairingID: 'c', iOSDeviceLTSK: 'd', iOSDeviceLTPK: 'e' },
      homes: [{ id: 42, name: 'Maison', timeZone: 'Europe/Paris', zones: [
        { id: 1, name: 'Salon', type: 'HEATING', leader: 'VA0000000002', serials: ['VA0000000002'] },
        { id: 2, name: 'Bureau', type: 'HEATING', leader: 'VA0000000003', serials: ['VA0000000003'] }] }] });
    const schedule = zoneSchedule({ timetable: { id: 1 }, blocks: threeDay });
    await store.updateSchedules(42, { copiedAt: 99, zones: { 1: schedule } });
    // A later room map refresh keeps the copy.
    await store.updateHome({ id: 42, name: 'Maison', timeZone: 'Europe/Paris', zones: [
      { id: 1, name: 'Salon', type: 'HEATING', leader: 'VA0000000002', serials: ['VA0000000002'] },
      { id: 2, name: 'Bureau', type: 'HEATING', leader: 'VA0000000003', serials: ['VA0000000003'] }] });
    assert.equal((await store.load()).homes[0].schedules.copiedAt, 99);
    await rejectsCode(store.updateSchedules(43, { copiedAt: 1, zones: {} }), 'LOCAL_MAP_REQUIRED');

    const writes = [];
    let now = new Date('2026-12-04T05:45:00Z');
    const link = { connected: false, accessories: parseAccessories({ accessories: [thermostat(2, 'VA0000000002'), thermostat(3, 'VA0000000003')] }),
      async connect() { this.connected = true; }, async close() { this.connected = false; },
      async read() { return new Map([[2, { [HAP.currentTemp]: 19 }], [3, { [HAP.currentTemp]: 18 }]]); },
      async write(aid, changes) { writes.push([aid, changes]); } };
    const local = new LocalClient({ link, store, now: () => now });
    await local.open();
    const rooms = await local.snapshot(42, 'CLASSIC');
    assert.deepEqual(rooms[0].program, { power: 'ON', celsius: 20.5, until: '22:00', from: '06:30', dayType: 'MONDAY_TO_FRIDAY' });
    assert.equal(rooms[0].programCopiedAt, 99);
    assert.deepEqual(rooms.map(r => r.nextBlockAt), [Date.parse('2026-12-04T21:00:00Z'), null]);
    assert.equal(rooms[0].resume, true);
    assert.deepEqual([rooms[1].program, rooms[1].resume], [null, false]);
    await local.command(42, 'CLASSIC', 1, { action: 'resume' });
    // Sunday 08:00 in Paris: the programme says off.
    now = new Date('2026-12-06T07:00:00Z');
    assert.equal(local.resumePlan(42, 1).block.power, 'OFF');
    await local.command(42, 'CLASSIC', 1, { action: 'resume' });
    assert.deepEqual(writes, [[2, [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, 20.5]]], [2, [[HAP.targetState, STATE.OFF]]]]);
    await rejectsCode(local.command(42, 'CLASSIC', 2, { action: 'resume' }), 'LOCAL_RESUME_UNSUPPORTED');
    // The end of a kept temperature: the programme, or the temperature chosen when there is nothing to go back to.
    assert.deepEqual(await local.resumeRoom(42, 1, 21), { power: 'OFF', celsius: null });
    assert.deepEqual(await local.resumeRoom(42, 2, 21), { power: 'ON', celsius: 21 });
    assert.deepEqual(writes.slice(2), [[2, [[HAP.targetState, STATE.OFF]]], [3, [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, 21]]]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
