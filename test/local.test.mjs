import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HAP, HomeKitLink, STATE, localAddress, parseAccessories, setupCode, shortType } from '../src/homekit.mjs';
import { LocalClient, UNMAPPED_HOME, localScale } from '../src/local.mjs';
import { LiveFeed } from '../src/live.mjs';
import { EventEmitter } from 'node:events';
import { PairingStore, validHomes } from '../src/pairing-store.mjs';
import { TadoClient } from '../src/client.mjs';
import { Auth } from '../src/auth.mjs';
import { ProtocolError, Transport } from '../src/transport.mjs';

const rejectsCode = (promise, code) => assert.rejects(promise, error => error instanceof ProtocolError && error.code === code);
const throwsCode = (fn, code) => assert.throws(fn, error => error instanceof ProtocolError && error.code === code);
const full = short => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;

// Reversible test double for safeStorage: proves the file never holds the keys in clear.
const cipher = (available = true) => ({
  available: () => available,
  encrypt: text => Buffer.from(Buffer.from(text).map(b => b ^ 0x5a)),
  decrypt: data => Buffer.from(data.map(b => b ^ 0x5a)).toString(),
});
const pairingData = { AccessoryPairingID: 'CC:22:3D:E3:CE:F6', AccessoryLTPK: 'aa', iOSDevicePairingID: 'id', iOSDeviceLTSK: 'secret-key', iOSDeviceLTPK: 'bb' };
const record = (homes = []) => ({ bridge: { id: 'CC:22:3D:E3:CE:F6', address: '192.168.1.20', port: 80, name: 'tado Internet Bridge' }, pairingData, homes });
async function tempStore(c = cipher()) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-'));
  return { dir, store: new PairingStore({ file: path.join(dir, 'pairing.bin'), cipher: c }) };
}

function thermostat(aid, serial, { name = 'Salon', target = 20, state = 3, current = 19.5, humidity = 48, valid = [0, 1, 3], min = 5, max = 25 } = {}) {
  return { aid, services: [
    { type: full('3E'), characteristics: [
      { type: full('30'), iid: 2, value: serial, perms: ['pr'] }, { type: full('23'), iid: 3, value: name, perms: ['pr'] }] },
    { type: full('4A'), characteristics: [
      { type: full('F'), iid: 10, value: 1, perms: ['pr', 'ev'] },
      { type: full('33'), iid: 11, value: state, perms: ['pr', 'pw', 'ev'], 'valid-values': valid },
      { type: full('11'), iid: 12, value: current, perms: ['pr', 'ev'] },
      { type: full('35'), iid: 13, value: target, perms: ['pr', 'pw', 'ev'], minValue: min, maxValue: max, minStep: 0.1 },
      { type: full('10'), iid: 14, value: humidity, perms: ['pr', 'ev'] }] },
  ] };
}

test('setup codes, local addresses and HAP types are validated strictly', () => {
  assert.equal(setupCode('03145154'), '031-45-154');
  assert.equal(setupCode('031-45-154'), '031-45-154');
  for (const bad of ['031-45-15', 'abc-de-fgh', '', null, 3145154]) throwsCode(() => setupCode(bad), 'INVALID_PIN');
  for (const ok of ['192.168.1.20', '10.0.0.2', '172.16.0.1', '172.31.255.1', '169.254.1.1', '127.0.0.1', 'fe80::1', 'fd00::2', '::1']) {
    assert.equal(localAddress(ok), true, ok);
  }
  for (const bad of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', 'bridge.local', 'http://192.168.1.2', '', null]) {
    assert.equal(localAddress(bad), false, String(bad));
  }
  assert.equal(shortType('0000004A-0000-1000-8000-0026BB765291'), '4A');
  assert.equal(shortType('0000000F-0000-1000-8000-0026BB765291'), 'F');
  assert.equal(shortType('4a'), '4A');
  assert.equal(shortType('E863F10F-079E-48FF-8F27-9C2605A29F52'), null);
});

test('accessory database keeps only thermostats with a valid serial and writable controls', () => {
  const raw = { accessories: [
    { aid: 1, services: [{ type: full('3E'), characteristics: [{ type: full('30'), iid: 2, value: 'IB1234567890', perms: ['pr'] }] }] },
    thermostat(2, 'VA1234567890'),
    thermostat(3, 'bad serial!'),
    { aid: 'x', services: [] },
  ] };
  const parsed = parseAccessories(raw);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].aid, 2);
  assert.equal(parsed[0].serial, 'VA1234567890');
  assert.deepEqual(parsed[0].chars[HAP.targetState].validValues, [0, 1, 3]);
  assert.equal(parsed[0].chars[HAP.targetTemp].writable, true);
  assert.equal(parsed[0].chars[HAP.currentTemp].writable, false);
  throwsCode(() => parseAccessories({}), 'LOCAL_INVALID_RESPONSE');
});

test('local setpoint bounds are the bridge bounds narrowed to a safe heating range', () => {
  assert.deepEqual(localScale({ writable: true, min: 10, max: 38, step: 0.1 }), { min: 10, max: 30, step: 0.1 });
  assert.deepEqual(localScale({ writable: true, min: 0, max: 25, step: 0.01 }), { min: 5, max: 25, step: 0.1 });
  assert.equal(localScale({ writable: false, min: 5, max: 25 }), null);
  assert.equal(localScale({ writable: true, min: 31, max: 38 }), null);
});

test('pairing store encrypts the keys, validates on load and merges room maps', async () => {
  const { dir, store } = await tempStore();
  try {
    assert.equal(await store.load(), null);
    await store.save(record());
    const bytes = await readFile(path.join(dir, 'pairing.bin'));
    assert.ok(!bytes.toString().includes('secret-key'), 'keys must not be stored in clear');
    const fresh = new PairingStore({ file: path.join(dir, 'pairing.bin'), cipher: cipher() });
    assert.equal((await fresh.load()).pairingData.iOSDeviceLTSK, 'secret-key');
    await fresh.updateHome({ id: 42, name: 'Maison', zones: [
      { id: 7, name: 'Salon', type: 'HEATING', leader: 'RU1234567890', serials: ['RU1234567890', 'VA1234567890', 'bad!'] }] }, 1000);
    const merged = await new PairingStore({ file: path.join(dir, 'pairing.bin'), cipher: cipher() }).load();
    assert.deepEqual(merged.homes[0].zones[0].serials, ['RU1234567890', 'VA1234567890']);
    assert.equal(merged.mappedAt, 1000);
    await fresh.remove();
    assert.equal(await fresh.load(), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('pairing store refuses to write without a keyring and rejects foreign or public addresses', async () => {
  const { dir, store } = await tempStore(cipher(false));
  try {
    await rejectsCode(store.save(record()), 'LOCAL_STORAGE_UNAVAILABLE');
    const ok = new PairingStore({ file: path.join(dir, 'pairing.bin'), cipher: cipher() });
    await rejectsCode(ok.save({ ...record(), bridge: { ...record().bridge, address: '8.8.8.8' } }), 'LOCAL_STORAGE_FAILED');
    await writeFile(path.join(dir, 'pairing.bin'), 'not encrypted json');
    await rejectsCode(ok.load(), 'LOCAL_STORAGE_CORRUPT');
    assert.deepEqual(validHomes([{ id: -1, zones: [] }, { id: 1, zones: [{ id: 'x' }], timeZone: 'Not a zone!' }]),
      [{ id: 1, name: '', timeZone: null, schedules: null, zones: [] }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function fakeLink(accessories, values) {
  const writes = [];
  return { writes, connected: false, accessories: parseAccessories({ accessories }),
    async connect() { this.connected = true; }, async close() { this.connected = false; },
    async read() { return new Map(Object.entries(values).map(([aid, v]) => [Number(aid), v])); },
    async write(aid, changes) { writes.push([aid, changes]); } };
}
const values = { 2: { [HAP.currentTemp]: 19.5, [HAP.targetTemp]: 20, [HAP.targetState]: STATE.AUTO, [HAP.humidity]: 48 },
  3: { [HAP.currentTemp]: 17, [HAP.targetTemp]: 18, [HAP.targetState]: STATE.HEAT } };

test('local client maps zones to their leader thermostat and keeps accessory ids private', async () => {
  const { dir, store } = await tempStore();
  try {
    await store.save(record([{ id: 42, name: 'Maison', zones: [
      { id: 7, name: 'Salon', type: 'HEATING', leader: 'VA0000000003', serials: ['VA0000000002', 'VA0000000003'] },
      { id: 8, name: 'Bureau', type: 'HEATING', leader: null, serials: ['VA0000000009'] },
      { id: 0, name: 'Eau chaude', type: 'HOT_WATER', leader: null, serials: [] }] }]));
    const link = fakeLink([thermostat(2, 'VA0000000002'), thermostat(3, 'VA0000000003', { valid: [0, 1] })], values);
    const local = new LocalClient({ link, store });
    await rejectsCode(local.homes(), 'LOCAL_NOT_CONNECTED');
    await local.open();
    assert.deepEqual(await local.homes(), [{ id: 42, name: 'Maison', generation: 'CLASSIC' }]);
    const rooms = await local.snapshot(42, 'CLASSIC');
    assert.deepEqual(rooms.map(r => [r.id, r.name, r.online, r.current, r.target, r.power, r.homekitMode, r.resume, r.controllable]), [
      [7, 'Salon', true, 17, 18, 'ON', 'HEAT', false, true],
      [8, 'Bureau', false, null, null, null, null, false, false]]);
    assert.ok(rooms.every(r => !('aid' in r)));
    await rejectsCode(local.snapshot(42, 'LINE_X'), 'LOCAL_GENERATION');
    await rejectsCode(local.snapshot(43, 'CLASSIC'), 'HOME_NOT_ALLOWED');
    assert.deepEqual(local.cost(), { requests: 0, atLeast: false });
    await rejectsCode(local.history(), 'LOCAL_UNSUPPORTED');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('local commands write HomeKit mode and setpoint, within bounds, and fail closed', async () => {
  const { dir, store } = await tempStore();
  try {
    await store.save(record());
    const link = fakeLink([thermostat(2, 'VA0000000002'), thermostat(3, 'VA0000000003', { valid: [0, 1] })], values);
    const local = new LocalClient({ link, store });
    await local.open();
    assert.deepEqual(await local.homes(), [{ id: UNMAPPED_HOME, name: 'tado Internet Bridge', generation: 'CLASSIC' }]);
    const rooms = await local.snapshot(UNMAPPED_HOME, 'CLASSIC');
    assert.deepEqual(rooms.map(r => [r.id, r.name]), [[2, 'Salon'], [3, 'Salon']]);
    await local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'set', power: 'ON', temperature: 21.5 });
    await local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'set', power: 'OFF' });
    await local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'resume' });
    assert.deepEqual(link.writes, [
      [2, [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, 21.5]]],
      [2, [[HAP.targetState, STATE.OFF]]],
      [2, [[HAP.targetState, STATE.AUTO]]]]);
    await rejectsCode(local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'set', power: 'ON', temperature: 26 }), 'INVALID_TEMPERATURE');
    await rejectsCode(local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'set', power: 'ON', temperature: 20.05 }), 'INVALID_TEMPERATURE');
    await rejectsCode(local.command(UNMAPPED_HOME, 'CLASSIC', 3, { action: 'resume' }), 'LOCAL_RESUME_UNSUPPORTED');
    await rejectsCode(local.command(UNMAPPED_HOME, 'CLASSIC', 99, { action: 'set', power: 'OFF' }), 'ROOM_NOT_CONTROLLABLE');
    await rejectsCode(local.command(UNMAPPED_HOME, 'CLASSIC', 2, { action: 'delete' }), 'INVALID_COMMAND');
    assert.equal(link.writes.length, 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cloud snapshot records which device serials belong to each zone, leader first', async () => {
  const responses = [];
  const transport = new Transport({ fetchImpl: async () => responses.shift() });
  const auth = new Auth(transport);
  const jwt = 'x.' + Buffer.from(JSON.stringify({ tado_homes: [{ id: 42 }] })).toString('base64url') + '.y';
  const client = new TadoClient(auth, transport);
  auth.access = async () => jwt; auth.homeIds = async () => [42];
  const json = body => new Response(JSON.stringify(body), { status: 200 });
  responses.push(json({ id: 42, name: 'Maison test' }));
  await client.homes();
  responses.push(json([{ id: 7, name: 'Salon', type: 'HEATING', devices: [
    { serialNo: 'VA0000000002', duties: [] }, { serialNo: 'RU0000000001', duties: ['ZONE_UI', 'ZONE_LEADER'] }] }]));
  responses.push(json({ zoneStates: { 7: {} } }));
  responses.push(json({ type: 'HEATING', temperatures: { celsius: { min: 5, max: 25, step: 0.1 } } }));
  await client.snapshot(42, 'CLASSIC');
  assert.deepEqual(client.zoneMap(42), { id: 42, name: 'Maison test', timeZone: null, zones: [
    { id: 7, name: 'Salon', type: 'HEATING', leader: 'RU0000000001', serials: ['VA0000000002', 'RU0000000001'] }] });
  assert.equal(client.zoneMap(43), null);
});

test('live feed follows the HomeKit session: events, periodic reading without them, resubscribe when lost', async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const link = Object.assign(new EventEmitter(), { connected: false, events: true, subscribes: 0,
    async subscribe() { this.subscribes++; return this.events; } });
  let polls = 0, opens = 0, reachable = false;
  const local = { async poll() { polls++; },
    async open() { opens++; if (!reachable) throw new ProtocolError('LOCAL_UNREACHABLE'); link.connected = true; link.emit('connected'); } };
  const live = new LiveFeed({ link, local, pollMs: 20, safetyMs: 10000, retryMs: 30, settleMs: 5 });
  try {
    // Cloud mode, bridge unreachable: retried by itself.
    await live.start();
    assert.equal(live.status().error, 'LOCAL_UNREACHABLE');
    reachable = true;
    await sleep(60);
    assert.ok(opens >= 2);
    assert.equal(live.status().source, 'events');
    assert.equal(polls, 1);
    // Events push the values: no periodic reading besides the slow safety one.
    await sleep(60);
    assert.equal(polls, 1);
    // The bridge drops the event connection: periodic reading, then a new subscription.
    link.emit('lost');
    await sleep(25);
    assert.equal(live.status().source, 'polling');
    assert.ok(polls >= 2);
    await sleep(40);
    assert.equal(live.status().source, 'events');
    assert.ok(link.subscribes >= 2);
    // A failed safety reading does not freeze the time of the last values while events keep arriving.
    local.poll = async () => { polls++; throw new ProtocolError('LOCAL_UNREACHABLE'); };
    link.emit('lost');
    await sleep(25);
    assert.equal(live.status().error, 'LOCAL_UNREACHABLE');
    const frozen = live.status().updatedAt;
    await sleep(5);
    link.emit('change');
    await sleep(15);
    assert.ok(live.status().updatedAt > frozen);
    local.poll = async () => { polls++; };
    // A bridge without events is read periodically.
    link.events = false;
    link.emit('connected');
    await sleep(70);
    assert.equal(live.status().source, 'polling');
    assert.equal(live.status().error, null);
    const before = polls;
    await sleep(50);
    assert.ok(polls > before);
    /* Session closed under the feed while still wanted (internet cut, local takeover could not reach the
       bridge): reopened by itself once the bridge answers again. */
    reachable = false;
    link.connected = false;
    link.emit('closed');
    const openedBefore = opens;
    await sleep(45);
    assert.ok(opens > openedBefore);
    assert.equal(live.status().source, null);
    reachable = true;
    await sleep(80);
    assert.equal(link.connected, true);
    assert.equal(live.status().source, 'polling');
    // Session closed (sign-out, failover): nothing more, and no reopening once stopped.
    live.stop();
    link.connected = false;
    link.emit('closed');
    const after = polls;
    await sleep(60);
    assert.equal(live.status().source, null);
    assert.equal(polls, after);
  } finally { live.stop(); link.emit('closed'); }
});

/* End to end against a simulated bridge (hap-nodejs) on the loopback interface: real pair-setup, encrypted
   session, reads and writes, exclusive pairing and removal. */
async function freePort() {
  return new Promise(resolve => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}
test('HomeKit link pairs, reads, writes and unpairs against a simulated bridge', { timeout: 60000 }, async () => {
  const require = createRequire(import.meta.url);
  const hap = require('hap-nodejs');
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-hap-'));
  hap.HAPStorage.setCustomStoragePath(dir);
  const { Bridge, Accessory, Service, Characteristic, uuid, Categories, MDNSAdvertiser } = hap;
  const bridge = new Bridge('tado Internet Bridge', uuid.generate('tadomngr-test-bridge'));
  const accessory = new Accessory('Salon', uuid.generate('tadomngr-test-salon'));
  accessory.getService(Service.AccessoryInformation).setCharacteristic(Characteristic.SerialNumber, 'VA0000000002');
  const service = accessory.addService(Service.Thermostat, 'Salon');
  let target = 20, mode = STATE.AUTO;
  service.getCharacteristic(Characteristic.TargetTemperature).setProps({ minValue: 5, maxValue: 25, minStep: 0.1 })
    .onGet(() => target).onSet(v => { target = v; });
  service.getCharacteristic(Characteristic.CurrentTemperature).onGet(() => 19.5);
  service.getCharacteristic(Characteristic.TargetHeatingCoolingState).onGet(() => mode).onSet(v => { mode = v; });
  service.addCharacteristic(Characteristic.CurrentRelativeHumidity).onGet(() => 48);
  bridge.addBridgedAccessory(accessory);
  let current = 19.5;
  service.getCharacteristic(Characteristic.CurrentTemperature).onGet(() => current);
  const port = await freePort();
  await bridge.publish({ username: 'CC:22:3D:E3:CE:F6', pincode: '031-45-154', port, bind: '127.0.0.1',
    category: Categories.BRIDGE, advertiser: MDNSAdvertiser.CIAO });
  const link = new HomeKitLink();
  let live = null;
  try {
    await rejectsCode(link.pair({ address: '127.0.0.1', port }, '111-11-111'), 'LOCAL_PAIRING_FAILED');
    const paired = await link.pair({ address: '127.0.0.1', port }, '03145154');
    assert.equal(paired.bridge.id, 'CC:22:3D:E3:CE:F6');
    // Single controller: a second pair-setup is refused while Tado° Manager holds the pairing.
    await rejectsCode(new HomeKitLink().pair({ address: '127.0.0.1', port }, '031-45-154'), 'LOCAL_PAIRING_FAILED');

    const { store } = await tempStore();
    await store.save({ ...paired, bridge: { ...paired.bridge, name: 'Bridge' } });
    const local = new LocalClient({ link, store });
    live = new LiveFeed({ link, local, settleMs: 10 });
    const updated = () => new Promise(resolve => live.once('update', resolve));
    let next = updated();
    await local.open();
    // Real time: subscription to HomeKit events, then a first full reading.
    await next;
    assert.equal(live.status().source, 'events');
    assert.equal(local.liveRooms(UNMAPPED_HOME)[0].current, 19.5);
    next = updated();
    current = 21.3;
    service.getCharacteristic(Characteristic.CurrentTemperature).updateValue(21.3);
    await next;
    assert.deepEqual(local.liveRooms(UNMAPPED_HOME).map(r => [r.current, r.humidity, r.online]), [[21.3, 48, true]]);
    current = 19.5;
    const [room] = await local.snapshot(UNMAPPED_HOME, 'CLASSIC');
    assert.deepEqual([room.name, room.current, room.target, room.humidity, room.homekitMode, room.controllable],
      ['Salon', 19.5, 20, 48, 'AUTO', true]);
    await local.command(UNMAPPED_HOME, 'CLASSIC', room.id, { action: 'set', power: 'ON', temperature: 21.5 });
    assert.equal(target, 21.5);
    assert.equal(mode, STATE.HEAT);
    await local.command(UNMAPPED_HOME, 'CLASSIC', room.id, { action: 'set', power: 'OFF' });
    assert.equal(mode, STATE.OFF);
    // Autopilot path: the setpoint is brought onto the bridge's 0.1 °C step.
    assert.deepEqual(await local.setRoom(UNMAPPED_HOME, room.id, { power: 'ON', celsius: 19.04 }), { power: 'ON', celsius: 19 });
    assert.deepEqual([target, mode], [19, STATE.HEAT]);

    await link.unpair(await store.load());
    // Freed: pairing works again once Tado° Manager removed itself.
    const again = await new HomeKitLink().pair({ address: '127.0.0.1', port }, '031-45-154');
    assert.equal(again.bridge.id, 'CC:22:3D:E3:CE:F6');
  } finally {
    live?.stop();
    await link.close();
    await bridge.unpublish();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a bridge that stops answering never blocks: each exchange has a deadline, then the connections are closed', async () => {
  // hap-controller double whose requests never end, as when the bridge drops a connection without closing it.
  const closed = [];
  const never = () => new Promise(() => {});
  class HttpClient extends EventEmitter {
    constructor() { super(); this.hang = false; }
    getAccessories() {
      if (this.hang) return never();
      return Promise.resolve({ accessories: [{ aid: 2, services: [
        { type: full('3E'), characteristics: [{ type: full('30'), iid: 2, value: 'RU1234567890', perms: ['pr'] }] },
        { type: full('4A'), characteristics: [
          { type: full('35'), iid: 10, value: 20, perms: ['pr', 'pw', 'ev'] },
          { type: full('33'), iid: 11, value: 3, perms: ['pr', 'pw', 'ev'] }] }] }] });
    }
    getCharacteristics() { return never(); }
    subscribeCharacteristics() { return never(); }
    setCharacteristics() { return never(); }
    pairSetup() { return never(); }
    close() { closed.push(this); return Promise.resolve(); }
  }
  const link = new HomeKitLink({ lib: { HttpClient }, exchangeMs: 20 });
  await link.connect(record());
  let lost = 0;
  link.on('lost', () => { lost += 1; });
  await rejectsCode(link.read(), 'LOCAL_UNREACHABLE');
  assert.equal(lost, 1);
  assert.equal(closed.length, 1);
  // The session stays usable: the next exchange opens a fresh connection (here, it hangs again and times out again).
  assert.equal(link.connected, true);
  await rejectsCode(link.subscribe(), 'LOCAL_EVENTS_FAILED');
  await rejectsCode(link.write(2, [[HAP.targetTemp, 21]]), 'LOCAL_WRITE_FAILED');
  await rejectsCode(link.pair({ address: '192.168.1.20', port: 80 }, '031-45-154'), 'LOCAL_PAIRING_FAILED');
  await link.close();

  // Opening the session on a bridge that does not answer fails instead of waiting.
  const hanging = new HomeKitLink({ lib: { HttpClient: class extends HttpClient { constructor() { super(); this.hang = true; } } }, exchangeMs: 20 });
  await rejectsCode(hanging.connect(record()), 'LOCAL_UNREACHABLE');
  assert.equal(hanging.connected, false);
});
