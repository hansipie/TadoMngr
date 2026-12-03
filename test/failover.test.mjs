import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HomeKitLink, STATE } from '../src/homekit.mjs';
import { LocalClient } from '../src/local.mjs';
import { PairingStore } from '../src/pairing-store.mjs';
import { zoneSchedule } from '../src/schedule.mjs';
import { Autopilot, DEFAULTS, SettingsFile } from '../src/autopilot.mjs';
import { Journal } from '../src/journal.mjs';
import { LocalHistory } from '../src/local-history.mjs';
import { LocalPeriod, Monitor } from '../src/connectivity.mjs';
import { Failover } from '../src/failover.mjs';

/* End to end: an internet cut, Tado° Manager taking over through a simulated tado° bridge (hap-nodejs on the loopback,
   real pairing and encrypted HomeKit session), the autopilot applying the copied programme, a change by hand,
   internet coming back, and the reconciliation of what was done locally. Only internet and the tado° session
   are simulated. */

const cipher = { available: () => true, encrypt: t => Buffer.from(Buffer.from(t).map(b => b ^ 0x5a)),
  decrypt: d => Buffer.from(d.map(b => b ^ 0x5a)).toString() };
const freePort = () => new Promise(resolve => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
// Whole-week programme: 20.5 °C all day, so the test does not depend on the time it runs.
const programme = zoneSchedule({ timetable: { id: 0 },
  blocks: [{ dayType: 'MONDAY_TO_SUNDAY', start: '00:00', end: '00:00', setting: { power: 'ON', temperature: { celsius: 20.5 } } }] });

// hap-nodejs keeps one storage folder per process: shared by both bridges, each with its own identity.
const hapDir = await mkdtemp(path.join(tmpdir(), 'tadomngr-hap-'));
const hap = createRequire(import.meta.url)('hap-nodejs');
hap.HAPStorage.setCustomStoragePath(hapDir);
test.after(() => rm(hapDir, { recursive: true, force: true }));
let bridges = 0;
async function simulatedBridge() {
  const n = ++bridges;
  const { Bridge, Accessory, Service, Characteristic, uuid, Categories, MDNSAdvertiser } = hap;
  const bridge = new Bridge('tado Internet Bridge', uuid.generate(`tadomngr-failover-bridge-${n}`));
  const accessory = new Accessory('Salon', uuid.generate(`tadomngr-failover-salon-${n}`));
  accessory.getService(Service.AccessoryInformation).setCharacteristic(Characteristic.SerialNumber, 'VA0000000002');
  const service = accessory.addService(Service.Thermostat, 'Salon');
  const state = { target: 18, mode: STATE.HEAT, current: 19 };
  service.getCharacteristic(Characteristic.TargetTemperature).setProps({ minValue: 5, maxValue: 25, minStep: 0.1 })
    .onGet(() => state.target).onSet(v => { state.target = v; });
  service.getCharacteristic(Characteristic.CurrentTemperature).onGet(() => state.current);
  // Like the real bridge: OFF and HEAT only, no AUTO.
  service.getCharacteristic(Characteristic.TargetHeatingCoolingState).setProps({ validValues: [0, 1] })
    .onGet(() => state.mode).onSet(v => { state.mode = v; });
  bridge.addBridgedAccessory(accessory);
  const port = await freePort();
  await bridge.publish({ username: `CC:22:3D:E3:CE:${(0xf0 + n).toString(16).toUpperCase()}`, pincode: '031-45-154', port, bind: '127.0.0.1',
    category: Categories.BRIDGE, advertiser: MDNSAdvertiser.CIAO });
  return { bridge, port, state };
}

async function setup(dir, port) {
  const link = new HomeKitLink();
  const paired = await link.pair({ address: '127.0.0.1', port }, '031-45-154');
  const store = new PairingStore({ file: path.join(dir, 'pairing.bin'), cipher });
  await store.save({ ...paired, bridge: { ...paired.bridge, name: 'Bridge' }, mappedAt: 1,
    homes: [{ id: 42, name: 'Maison', timeZone: 'Europe/Paris',
      zones: [{ id: 7, name: 'Salon', type: 'HEATING', leader: 'VA0000000002', serials: ['VA0000000002'] }] }] });
  await store.updateSchedules(42, { copiedAt: 1, zones: { 7: programme } });
  let now = Date.parse('2026-12-04T08:00:00Z');
  const clock = () => now;
  const local = new LocalClient({ link, store, now: clock });
  const journal = new Journal({ file: path.join(dir, 'journal.jsonl'), now: clock });
  const settings = new SettingsFile({ file: path.join(dir, 'autopilot.json') });
  const autopilot = new Autopilot({ local, journal, settings, now: clock, intervalMs: 3600000,
    history: new LocalHistory({ directory: path.join(dir, 'history') }) });
  const period = new LocalPeriod({ file: path.join(dir, 'period.json') });
  const cloud = { connected: true };
  const failover = new Failover({ resources: () => ({ local, autopilot, period, journal }), cloudConnected: () => cloud.connected, now: clock });
  const events = [];
  failover.on('event', e => events.push(e));
  // Internet watch with a scripted probe, wired like the main process.
  let internet = true;
  const monitor = new Monitor({ probe: async () => internet, now: clock });
  const actions = [];
  monitor.on('change', ({ online }) => { actions.push(failover.onConnectivity(online)); });
  const checks = async n => { for (let i = 0; i < n; i++) await monitor.check(); return Promise.all(actions.splice(0)); };
  return { link, store, local, journal, settings, autopilot, period, cloud, failover, events, monitor, checks,
    setInternet: v => { internet = v; }, advance: ms => { now += ms; }, at: clock };
}

test('internet cut: Tado° Manager takes over through the bridge, applies the programme, then hands back and reconciles', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-failover-'));
  const { bridge, port, state } = await simulatedBridge();
  let s;
  try {
    s = await setup(dir, port);
    // Signed in to tado°, relay on.
    await s.failover.cloudSession();
    await s.settings.save({ ...DEFAULTS, failover: true });
    assert.deepEqual(await s.checks(1), [null], 'online at first check: nothing to do');
    assert.equal(s.failover.mode, 'cloud');

    // Cut: two failures are not enough, the third switches to local.
    s.setInternet(false);
    assert.deepEqual(await s.checks(2), []);
    assert.equal(s.failover.mode, 'cloud');
    assert.deepEqual(await s.checks(1), ['outage']);
    assert.equal(s.failover.mode, 'local');
    assert.ok(s.failover.outage);
    assert.equal(s.local.connected, true);
    assert.deepEqual(s.events, ['outage']);
    assert.equal(s.autopilot.status().driving, true, 'drives although local driving was never switched on');

    // The autopilot applies the programme's block through the encrypted HomeKit session.
    await s.autopilot.tick();
    assert.deepEqual([state.target, state.mode], [20.5, STATE.HEAT]);
    // Nothing reconciled while still cut off.
    assert.deepEqual(await s.failover.reconcile(), { rooms: [] });

    // A change by hand in local mode (what the main process does for a confirmed command).
    s.advance(60000);
    await s.local.command(42, 'CLASSIC', 7, { action: 'set', power: 'ON', temperature: 22 });
    await s.journal.add({ home: 42, room: 7, name: 'Salon', reason: 'manuel', power: 'ON', celsius: 22 });
    s.autopilot.noteManual(42, 7);
    s.advance(60000);
    await s.autopilot.tick();
    assert.equal(state.target, 22, 'the change by hand stands until the next block');

    // Internet back: first success hands back to the cloud.
    s.advance(60000);
    s.setInternet(true);
    assert.deepEqual(await s.checks(1), ['online']);
    assert.equal(s.failover.mode, 'cloud');
    assert.equal(s.failover.outage, null);
    assert.equal(s.local.connected, false, 'HomeKit session closed');
    assert.equal(s.autopilot.status().running, false);
    assert.deepEqual(s.events, ['outage', 'online']);

    // Reconciliation: one room, two local changes, the last one by hand.
    const report = await s.failover.reconcile();
    assert.equal(report.cause, 'outage');
    assert.ok(report.until > report.since);
    assert.deepEqual(report.rooms.map(r => [r.room, r.name, r.count, r.failed, r.last.reason, r.last.celsius]),
      [[7, 'Salon', 2, 0, 'manuel', 22]]);
    await s.failover.reconcileDone();
    assert.deepEqual(await s.failover.reconcile(), { rooms: [] });

    // A later cut with the bridge unreachable too: Tado° Manager stays on the cloud.
    await s.link.close();
    await bridge.unpublish();
    s.setInternet(false);
    assert.deepEqual(await s.checks(3), ['bridge-unreachable']);
    assert.equal(s.failover.mode, 'cloud');
    assert.equal(s.failover.outage, null);
  } finally {
    s?.autopilot.stop();
    await s?.link.close();
    await bridge.unpublish().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('started without internet nor tado° session: local at once, signed out when internet returns, reconciled after login', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tadomngr-failover-'));
  const { bridge, port, state } = await simulatedBridge();
  let s;
  try {
    s = await setup(dir, port);
    s.cloud.connected = false;
    // Relay off: no takeover at launch.
    assert.deepEqual(await s.failover.startup(async () => false), { connected: false });
    await s.settings.save({ ...DEFAULTS, failover: true });
    assert.deepEqual(await s.failover.startup(async () => true), { connected: false }, 'internet up: the cloud drives');
    assert.deepEqual(await s.failover.startup(async () => false), { connected: true, mode: 'local', outage: true });
    await s.autopilot.tick();
    assert.equal(state.target, 20.5);

    s.advance(120000);
    assert.equal(await s.failover.onConnectivity(true), 'online-login');
    assert.equal(s.failover.mode, null, 'no session to go back to');
    assert.deepEqual(s.events, ['outage', 'online-login']);
    assert.deepEqual(await s.failover.reconcile(), { rooms: [] }, 'waits for a tado° session');

    // Login: the period closes and its changes are offered.
    s.advance(60000);
    s.cloud.connected = true;
    await s.failover.cloudSession();
    const report = await s.failover.reconcile();
    assert.deepEqual(report.rooms.map(r => [r.name, r.last.reason, r.last.celsius]), [['Salon', 'programme', 20.5]]);
  } finally {
    s?.autopilot.stop();
    await s?.link.close();
    await bridge.unpublish().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('local mode chosen by hand is never switched by the internet watch, and signing out ends it', async () => {
  const calls = [];
  const local = { open: async () => calls.push('open'), close: async () => calls.push('close') };
  const autopilot = { outage: false, load: async () => ({ failover: true }), start: async () => calls.push('start'),
    stop: () => calls.push('stop') };
  const period = { begin: async (at, cause) => calls.push(`begin:${cause}`), end: async () => calls.push('end') };
  const failover = new Failover({ resources: () => ({ local, autopilot, period }), cloudConnected: () => false, now: () => 5 });
  await failover.startLocal();
  assert.equal(failover.mode, 'local');
  assert.equal(await failover.onConnectivity(false), null);
  assert.equal(await failover.onConnectivity(true), null);
  assert.equal(failover.mode, 'local');
  await failover.signOut();
  assert.equal(failover.mode, null);
  assert.deepEqual(calls, ['open', 'begin:local', 'start', 'stop', 'close']);
});
