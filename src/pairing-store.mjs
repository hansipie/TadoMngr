import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { ProtocolError } from './transport.mjs';
import { localAddress, SERIAL } from './homekit.mjs';
import { validSchedules } from './schedule.mjs';

/* Encrypted, single-file storage of the HomeKit pairing and of the room map captured from the cloud.
   The cipher is Electron's safeStorage (OS keyring) in the app, and a test double in the regression tests.
   Without a real keyring nothing is written: the pairing keys would otherwise sit on disk in clear. */

const KEYS = ['AccessoryPairingID', 'AccessoryLTPK', 'iOSDevicePairingID', 'iOSDeviceLTSK', 'iOSDeviceLTPK'];
const name = value => (typeof value === 'string' ? value.slice(0, 120) : '');

function validRecord(value) {
  const b = value?.bridge, p = value?.pairingData;
  if (value?.version !== 1 || !b || typeof b.id !== 'string' || !localAddress(b.address)
    || !Number.isInteger(b.port) || b.port < 1 || b.port > 65535) return null;
  if (!p || !KEYS.every(k => typeof p[k] === 'string' && p[k].length > 0 && p[k].length < 512)) return null;
  return { version: 1, bridge: { id: b.id, address: b.address, port: b.port, name: name(b.name) },
    pairingData: Object.fromEntries(KEYS.map(k => [k, p[k]])),
    homes: validHomes(value.homes) ?? [], mappedAt: Number.isFinite(value.mappedAt) ? value.mappedAt : null };
}

// Room map: zone id, name, type and the serial numbers of its devices (leader first when known).
export function validHomes(homes) {
  if (!Array.isArray(homes)) return null;
  return homes.filter(h => Number.isSafeInteger(h?.id) && h.id > 0 && Array.isArray(h.zones)).slice(0, 10).map(h => ({
    id: h.id, name: name(h.name),
    timeZone: typeof h.timeZone === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(h.timeZone) ? h.timeZone : null,
    schedules: validSchedules(h.schedules),
    zones: h.zones.filter(z => Number.isSafeInteger(z?.id) && z.id >= 0).slice(0, 100).map(z => ({
      id: z.id, name: name(z.name), type: typeof z.type === 'string' ? z.type.slice(0, 40) : '',
      leader: typeof z.leader === 'string' && SERIAL.test(z.leader) ? z.leader : null,
      serials: (Array.isArray(z.serials) ? z.serials : []).filter(s => typeof s === 'string' && SERIAL.test(s)).slice(0, 30),
    })),
  }));
}

export class PairingStore {
  #cache;
  constructor({ file, cipher }) { this.file = file; this.cipher = cipher; }
  get available() { return this.cipher.available(); }

  async load() {
    if (this.#cache !== undefined) return this.#cache;
    let data;
    try { data = await readFile(this.file); }
    catch (error) {
      if (error?.code === 'ENOENT') { this.#cache = null; return null; }
      throw new ProtocolError('LOCAL_STORAGE_FAILED');
    }
    if (!this.available) throw new ProtocolError('LOCAL_STORAGE_UNAVAILABLE');
    let record = null;
    try { record = validRecord(JSON.parse(await this.cipher.decrypt(data))); } catch { /* unreadable or foreign file */ }
    if (!record) throw new ProtocolError('LOCAL_STORAGE_CORRUPT');
    this.#cache = record;
    return record;
  }

  async save(record) {
    if (!this.available) throw new ProtocolError('LOCAL_STORAGE_UNAVAILABLE');
    const valid = validRecord({ version: 1, ...record });
    if (!valid) throw new ProtocolError('LOCAL_STORAGE_FAILED');
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, await this.cipher.encrypt(JSON.stringify(valid)), { mode: 0o600 });
      await rename(temporary, this.file);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new ProtocolError('LOCAL_STORAGE_FAILED');
    }
    this.#cache = valid;
    return valid;
  }

  // Merges one home's room map, read from the cloud, into the stored record (other homes are kept).
  // The copied programmes are kept unless the call brings new ones.
  async updateHome(home, now = Date.now()) {
    const record = await this.load();
    if (!record) return null;
    const previous = record.homes.find(h => h.id === home?.id);
    const [valid] = validHomes([{ schedules: previous?.schedules, ...home }]) ?? [];
    if (!valid) return record;
    return this.save({ ...record, homes: [...record.homes.filter(h => h.id !== valid.id), valid], mappedAt: now });
  }

  // Stores the programme copy of a home already in the room map.
  async updateSchedules(homeId, schedules) {
    const record = await this.load();
    if (!record) throw new ProtocolError('LOCAL_NOT_PAIRED');
    const home = record.homes.find(h => h.id === homeId);
    if (!home) throw new ProtocolError('LOCAL_MAP_REQUIRED');
    const valid = validSchedules(schedules);
    if (!valid) throw new ProtocolError('INVALID_SCHEDULE');
    return this.save({ ...record, homes: record.homes.map(h => (h.id === homeId ? { ...h, schedules: valid } : h)) });
  }

  async remove() {
    await rm(this.file, { force: true }).catch(() => { throw new ProtocolError('LOCAL_STORAGE_FAILED'); });
    this.#cache = null;
  }
}
