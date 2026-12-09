import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { ProtocolError } from './transport.mjs';

/* Local link to a tado° Internet Bridge V3+ over HomeKit (HAP over IP).
   After pair-verify every exchange is encrypted (ChaCha20-Poly1305), so nothing travels in clear on the LAN.
   The bridge accepts a single HomeKit controller: pairing Tado° Manager removes any other local controller. */

// Short HAP type ids (Apple base UUID 0000XXXX-0000-1000-8000-0026BB765291).
export const HAP = Object.freeze({
  info: '3E', serial: '30', name: '23',
  thermostat: '4A', currentState: 'F', targetState: '33', currentTemp: '11', targetTemp: '35', humidity: '10',
  battery: '96', lowBattery: '79',
});
// HomeKit TargetHeatingCoolingState values.
export const STATE = Object.freeze({ OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 });
const NAMES = Object.fromEntries(Object.entries(HAP).map(([name, type]) => [type, name]));
const BASE = /^0*([0-9A-F]{1,8})-0000-1000-8000-0026BB765291$/i;
export function shortType(type) {
  if (typeof type !== 'string') return null;
  const full = BASE.exec(type);
  if (full) return full[1].toUpperCase().replace(/^0+(?=.)/, '');
  return /^[0-9A-F]{1,8}$/i.test(type) ? type.toUpperCase().replace(/^0+(?=.)/, '') : null;
}

// Setup code printed on the bridge: XXX-XX-XXX (dashes optional on input).
export function setupCode(value) {
  const digits = typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
  if (!/^\d{8}$/.test(digits)) throw new ProtocolError('INVALID_PIN');
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

// Only addresses that cannot leave the local network: RFC 1918, link-local, loopback, IPv6 ULA and link-local.
export function localAddress(value) {
  if (typeof value !== 'string') return false;
  const kind = isIP(value);
  if (kind === 4) {
    const [a, b] = value.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (kind === 6) {
    const v = value.toLowerCase();
    return v === '::1' || /^fe[89ab]/.test(v) || /^f[cd]/.test(v);
  }
  return false;
}
export function port(value) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new ProtocolError('INVALID_ADDRESS');
  return value;
}
const DEVICE_ID = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
export const SERIAL = /^[A-Z0-9]{6,32}$/;
const text = value => (typeof value === 'string' ? value.slice(0, 120) : '');

/* Reduces the accessory database to the thermostats Tado° Manager drives: instance ids, current values and the
   bounds the bridge itself declares. Anything else (other services, unknown characteristics) is ignored. */
export function parseAccessories(raw) {
  if (!raw || !Array.isArray(raw.accessories)) throw new ProtocolError('LOCAL_INVALID_RESPONSE');
  const result = [];
  for (const accessory of raw.accessories) {
    const aid = Number(accessory?.aid);
    if (!Number.isSafeInteger(aid) || aid < 1 || !Array.isArray(accessory.services)) continue;
    const chars = {};
    let serial = null, name = '';
    for (const service of accessory.services) {
      const kind = shortType(service?.type);
      for (const c of Array.isArray(service?.characteristics) ? service.characteristics : []) {
        const type = shortType(c?.type), iid = Number(c?.iid);
        if (!type || !Number.isSafeInteger(iid) || iid < 1) continue;
        const perms = Array.isArray(c.perms) ? c.perms : [];
        if (kind === HAP.info && type === HAP.serial && typeof c.value === 'string') serial = c.value.toUpperCase();
        if (kind === HAP.info && type === HAP.name) name = text(c.value);
        const wanted = kind === HAP.thermostat
          ? [HAP.currentState, HAP.targetState, HAP.currentTemp, HAP.targetTemp, HAP.humidity]
          : kind === HAP.battery ? [HAP.lowBattery] : [];
        if (!wanted.includes(type) || chars[type]) continue;
        chars[type] = { iid, readable: perms.includes('pr'), writable: perms.includes('pw'), events: perms.includes('ev'),
          min: Number.isFinite(c.minValue) ? c.minValue : null, max: Number.isFinite(c.maxValue) ? c.maxValue : null,
          step: Number.isFinite(c.minStep) ? c.minStep : null,
          validValues: Array.isArray(c['valid-values']) ? c['valid-values'].filter(Number.isInteger) : null,
          value: c.value };
      }
    }
    if (!chars[HAP.targetTemp] || !chars[HAP.targetState] || !serial || !SERIAL.test(serial)) continue;
    result.push({ aid, serial, name, chars });
  }
  return result;
}

const TIMED_OUT = 'HomeKit exchange timed out';
let library = null;
function hapController() {
  // Only the IP transport is used; the optional Bluetooth module is never loaded on this path.
  if (!library) library = createRequire(import.meta.url)('hap-controller');
  return library;
}

/* Events: 'connected' and 'closed' (session opened or ended), 'change' (values pushed by the bridge, already in
   `values`), 'lost' (the bridge dropped the event connection: subscribe again). */
export class HomeKitLink extends EventEmitter {
  #client = null;
  #bridge = null;
  #accessories = [];
  #discovered = new Map();
  // "aid.iid" → [aid, short type] for the characteristics Tado° Manager uses, and their last known values.
  #index = new Map();
  #values = new Map();
  constructor({ lib = null, discoveryMs = 6000, exchangeMs = 12000, traffic = null } = {}) {
    super();
    this.lib = lib; this.discoveryMs = discoveryMs; this.exchangeMs = exchangeMs; this.traffic = traffic;
  }

  // An exchange with its deadline, recorded for the Communications window.
  async #exchange(client, operation, bridge, exchange, { sent = null, received = () => null, refused = () => false } = {}) {
    const end = this.traffic?.start('homekit', operation, { target: `${bridge.address}:${bridge.port}`, sent });
    try {
      const result = await this.#within(client, exchange);
      const no = refused(result);
      end?.({ ok: !no, error: no ? 'REFUSED' : null, received: received(result) });
      return result;
    } catch (error) { end?.({ ok: false, error: error?.message === TIMED_OUT ? 'TIMEOUT' : 'FAILED' }); throw error; }
  }
  // Characteristics as { thermostat: { name: value } }; only those Tado° Manager uses.
  #named(list) {
    const result = {};
    for (const c of Array.isArray(list) ? list : []) {
      const [aid, type] = this.#index.get(`${Number(c?.aid)}.${Number(c?.iid)}`) ?? [];
      const accessory = this.#accessories.find(a => a.aid === aid);
      if (accessory) (result[accessory.name || accessory.serial] ??= {})[NAMES[type]] = c.status ? { status: c.status } : c.value ?? null;
    }
    return result;
  }

  /* The bridge can drop a connection without closing it: hap-controller then waits for an answer forever, and
     everything queued behind it (interface, autopilot) waits too. Every exchange has a deadline. Past it, the
     client's connections are closed (the next exchange opens a fresh one) and, for the open session, the event
     subscription is reported lost. The caller turns the rejection into its own error code. */
  async #within(client, exchange) {
    let timer, late = false;
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => { late = true; resolve(); }, this.exchangeMs);
      timer.unref?.();
    });
    try {
      const result = await Promise.race([exchange, deadline]);
      if (!late) return result;
    } finally { clearTimeout(timer); }
    await client.close().catch(() => {});
    if (this.#client === client) this.emit('lost');
    throw new Error(TIMED_OUT);
  }
  get #hap() { return this.lib ?? hapController(); }
  get connected() { return !!this.#client; }
  get accessories() { return this.#accessories; }
  // Last values read or pushed, keyed by aid then short type. Never a request to the bridge.
  get values() { return this.#values; }

  /* Browses _hap._tcp for a few seconds. Only accessories on a local address are kept; the renderer only
     ever receives the opaque device id and a display name. */
  async discover(ms = this.discoveryMs) {
    const discovery = new this.#hap.IPDiscovery();
    const found = new Map();
    const end = this.traffic?.start('homekit', 'discover', { target: '_hap._tcp' });
    discovery.on('serviceUp', service => {
      if (!DEVICE_ID.test(service?.id ?? '')) return;
      const address = [service.address, ...(service.allAddresses ?? [])].find(localAddress);
      if (!address || !Number.isInteger(service.port)) return;
      found.set(service.id.toUpperCase(), { id: service.id.toUpperCase(), address, port: service.port,
        name: text(service.name).replace(/\._hap\._tcp\.local\.?$/, ''), model: text(service.md),
        category: Number(service.ci), availableToPair: service.availableToPair === true });
    });
    discovery.start();
    try { await new Promise(resolve => setTimeout(resolve, ms)); }
    finally { discovery.stop(); }
    end?.({ ok: true, received: [...found.values()].map(({ name, model, address }) => ({ name, model, address })) });
    this.#discovered = found;
    // tado° bridges first; other HomeKit accessories stay listed so a renamed bridge can still be chosen.
    return [...found.values()].sort((a, b) => Number(/tado/i.test(b.name + b.model)) - Number(/tado/i.test(a.name + a.model)));
  }
  discovered(id) {
    const entry = typeof id === 'string' ? this.#discovered.get(id.toUpperCase()) : null;
    if (!entry) throw new ProtocolError('LOCAL_BRIDGE_UNKNOWN');
    return entry;
  }

  // Pair-setup with the code printed on the bridge. Returns the long-term keys to store encrypted.
  async pair({ id, address, port: p }, pin) {
    const code = setupCode(pin);
    if (!localAddress(address)) throw new ProtocolError('INVALID_ADDRESS');
    const client = new this.#hap.HttpClient(id ?? 'UNKNOWN', address, port(p));
    try {
      await this.#exchange(client, 'pair', { address, port: p }, client.pairSetup(code));
      const pairingData = client.getLongTermData();
      if (!pairingData?.AccessoryPairingID) throw new ProtocolError('LOCAL_PAIRING_FAILED');
      // hap-controller keeps the accessory pairing id hex-encoded (the ASCII form is XX:XX:XX:XX:XX:XX).
      const ascii = Buffer.from(String(pairingData.AccessoryPairingID), 'hex').toString();
      const bridgeId = DEVICE_ID.test(ascii) ? ascii.toUpperCase() : (id ?? 'UNKNOWN');
      return { bridge: { id: bridgeId, address, port: p }, pairingData };
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      // Wrong code, already paired to another controller, or bridge refusing: never echo the raw reason.
      throw new ProtocolError('LOCAL_PAIRING_FAILED');
    } finally { await client.close().catch(() => {}); }
  }

  async connect(record) {
    await this.close();
    const { bridge, pairingData } = record;
    if (!localAddress(bridge.address)) throw new ProtocolError('INVALID_ADDRESS');
    const client = new this.#hap.HttpClient(bridge.id, bridge.address, port(bridge.port), pairingData,
      { usePersistentConnections: true });
    let accessories;
    try {
      accessories = parseAccessories(await this.#exchange(client, 'accessories', bridge, client.getAccessories(),
        { received: raw => ({ accessories: Array.isArray(raw?.accessories) ? raw.accessories.length : 0 }) }));
    } catch (error) {
      await client.close().catch(() => {});
      throw error instanceof ProtocolError ? error : new ProtocolError('LOCAL_UNREACHABLE');
    }
    this.#accessories = accessories;
    this.#index = new Map();
    for (const accessory of accessories) {
      for (const [type, c] of Object.entries(accessory.chars)) this.#index.set(`${accessory.aid}.${c.iid}`, [accessory.aid, type]);
    }
    this.#values = new Map(accessories.map(a => [a.aid, {}]));
    // Notices from a session that has since been replaced are ignored.
    client.on('event', event => { if (this.#client === client) this.#pushed(event); });
    client.on('event-disconnect', () => { if (this.#client === client) this.emit('lost'); });
    this.#client = client;
    this.#bridge = bridge;
    this.emit('connected');
    return this.#accessories;
  }

  // Current values of every readable characteristic Tado° Manager uses, keyed by aid then short type.
  async read() {
    if (!this.#client) throw new ProtocolError('LOCAL_NOT_CONNECTED');
    const keys = [];
    for (const [key, [aid, type]] of this.#index) {
      if (this.#accessories.find(a => a.aid === aid)?.chars[type]?.readable) keys.push(key);
    }
    const values = new Map(this.#accessories.map(a => [a.aid, {}]));
    if (!keys.length) return values;
    const client = this.#client;
    let raw;
    try { raw = await this.#exchange(client, 'read', this.#bridge, client.getCharacteristics(keys),
      { received: answer => this.#named(answer?.characteristics) }); }
    catch { throw new ProtocolError('LOCAL_UNREACHABLE'); }
    for (const c of Array.isArray(raw?.characteristics) ? raw.characteristics : []) {
      const target = this.#index.get(`${Number(c?.aid)}.${Number(c?.iid)}`);
      if (target && (c.status === undefined || c.status === 0)) values.get(target[0])[target[1]] = c.value;
    }
    if (this.#client === client) this.#values = values;
    return values;
  }

  /* Asks the bridge to push every change of the values Tado° Manager shows (HomeKit events, on their own encrypted
     connection). Returns false when the bridge offers no event for them: the caller then reads periodically. */
  async subscribe() {
    if (!this.#client) throw new ProtocolError('LOCAL_NOT_CONNECTED');
    const keys = [];
    for (const [key, [aid, type]] of this.#index) {
      const c = this.#accessories.find(a => a.aid === aid)?.chars[type];
      if (c?.events && c.readable) keys.push(key);
    }
    if (!keys.length) return false;
    const client = this.#client;
    try { await this.#exchange(client, 'subscribe', this.#bridge, client.subscribeCharacteristics(keys),
      { sent: { characteristics: keys.length } }); }
    catch { throw new ProtocolError('LOCAL_EVENTS_FAILED'); }
    return true;
  }

  // A pushed event: only known characteristics, with a successful status, update the cache.
  #pushed(event) {
    let changed = false;
    for (const c of Array.isArray(event?.characteristics) ? event.characteristics : []) {
      const target = this.#index.get(`${Number(c?.aid)}.${Number(c?.iid)}`);
      if (!target || c.value === undefined || (c.status !== undefined && c.status !== 0)) continue;
      const entry = this.#values.get(target[0]);
      if (entry) { entry[target[1]] = c.value; changed = true; }
    }
    this.traffic?.start('homekit', 'event', { target: `${this.#bridge.address}:${this.#bridge.port}`, incoming: true })(
      { ok: true, received: this.#named(event?.characteristics) });
    if (changed) this.emit('change');
  }

  // Writes are never retried: an error after sending does not prove the bridge ignored the command.
  async write(aid, changes) {
    if (!this.#client) throw new ProtocolError('LOCAL_NOT_CONNECTED');
    const accessory = this.#accessories.find(a => a.aid === aid);
    if (!accessory) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const payload = {};
    for (const [type, value] of changes) {
      const c = accessory.chars[type];
      if (!c?.writable) throw new ProtocolError('LOCAL_UNSUPPORTED');
      payload[`${aid}.${c.iid}`] = value;
    }
    let result;
    const client = this.#client;
    const refused = answer => (Array.isArray(answer?.characteristics) ? answer.characteristics : []).some(c => c?.status && c.status !== 0);
    try {
      result = await this.#exchange(client, 'write', this.#bridge, client.setCharacteristics(payload), { refused,
        sent: { [accessory.name || accessory.serial]: Object.fromEntries(changes.map(([type, value]) => [NAMES[type], value])) },
        received: answer => (answer?.characteristics ? this.#named(answer.characteristics) : null) });
    } catch { throw new ProtocolError('LOCAL_WRITE_FAILED'); }
    if (refused(result)) throw new ProtocolError('LOCAL_WRITE_FAILED');
  }

  // Removes Tado° Manager's own pairing from the bridge, which frees it for another controller.
  async unpair(record) {
    const client = this.#client ?? new this.#hap.HttpClient(record.bridge.id, record.bridge.address,
      port(record.bridge.port), record.pairingData);
    const open = !!this.#client;
    try { await this.#exchange(client, 'unpair', record.bridge, client.removePairing(record.pairingData.iOSDevicePairingID)); }
    catch { throw new ProtocolError('LOCAL_UNREACHABLE'); }
    finally {
      await client.close().catch(() => {}); this.#client = null; this.#accessories = []; this.#values = new Map();
      if (open) this.emit('closed');
    }
  }

  async close() {
    const client = this.#client;
    this.#client = null;
    if (!client) return;
    this.#values = new Map();
    await client.close().catch(() => {});
    this.emit('closed');
  }
}
