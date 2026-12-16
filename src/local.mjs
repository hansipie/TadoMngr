import { ProtocolError } from './transport.mjs';
import { temperature } from './settings.mjs';
import { HAP, STATE } from './homekit.mjs';
import { blockEnd, currentBlock } from './schedule.mjs';

/* Local mode: same shapes as TadoClient (homes, snapshot, command) so the interface is shared, but every
   exchange goes to the bridge over HomeKit. No tado° account, no API quota.
   Room names and the room-to-thermostat map come from the last cloud read stored with the pairing;
   without it, each thermostat is shown on its own under its HomeKit name. */

export const UNMAPPED_HOME = 0;
const SAFE = { min: 5, max: 30 };
const MODES = { [STATE.OFF]: 'OFF', [STATE.HEAT]: 'HEAT', [STATE.COOL]: 'COOL', [STATE.AUTO]: 'AUTO' };
const finite = value => (Number.isFinite(value) ? value : null);
// A setpoint brought onto the bridge's step and clamped to its bounds.
export function fit({ min, max, step }, celsius) {
  return Number(Math.min(max, Math.max(min, Math.round((celsius - min) / step) * step + min)).toFixed(2));
}

// Setpoint bounds declared by the bridge, narrowed to a safe heating range; null when unusable.
export function localScale(c) {
  if (!c?.writable) return null;
  const min = Math.max(SAFE.min, c.min ?? SAFE.min), max = Math.min(SAFE.max, c.max ?? SAFE.max);
  const step = c.step && c.step >= 0.1 ? c.step : 0.1;
  return min < max ? { min, max, step } : null;
}

// What the bridge says about one room right now, from the values of its thermostat.
export function roomState(accessory, v) {
  const state = v[HAP.targetState];
  return { online: !!accessory && Number.isFinite(v[HAP.currentTemp]),
    current: finite(v[HAP.currentTemp]), humidity: finite(v[HAP.humidity]), target: finite(v[HAP.targetTemp]),
    power: state === STATE.OFF ? 'OFF' : Number.isInteger(state) ? 'ON' : null, homekitMode: MODES[state] ?? null,
    lowBattery: accessory && Number.isInteger(v[HAP.lowBattery]) ? v[HAP.lowBattery] === 1 : null,
    heating: Number.isInteger(v[HAP.currentState]) ? v[HAP.currentState] === 1 : null };
}

export class LocalClient {
  #record = null;
  #rooms = new Map();
  #queue = Promise.resolve();
  constructor({ link, store, now = () => new Date() }) { this.link = link; this.store = store; this.now = now; }
  get connected() { return this.link.connected; }

  async open() {
    const record = await this.store.load();
    if (!record) throw new ProtocolError('LOCAL_NOT_PAIRED');
    await this.link.connect(record);
    this.#record = record;
  }
  async close() { this.#rooms.clear(); this.#record = null; await this.link.close(); }
  clear() { this.#rooms.clear(); }
  cost() { return { requests: 0, atLeast: false }; }

  async homes() {
    this.#require();
    const homes = this.#record.homes.map(h => ({ id: h.id, name: h.name || `Maison ${h.id}`, generation: 'CLASSIC' }));
    return homes.length ? homes : [{ id: UNMAPPED_HOME, name: this.#record.bridge.name || 'Bridge tado°', generation: 'CLASSIC' }];
  }

  // The interface and the local autopilot share one HomeKit session: their exchanges never interleave.
  #exclusive(work) {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => {});
    return run;
  }

  snapshot(homeId, generation) { return this.#exclusive(() => this.#snapshot(homeId, generation)); }
  async #snapshot(homeId, generation) {
    this.#require();
    if (generation !== 'CLASSIC') throw new ProtocolError('LOCAL_GENERATION');
    const home = this.#home(homeId);
    const values = await this.link.read();
    const now = this.now();
    const rooms = this.#entries(home).map(({ id, name, accessory, devices }) => {
      // The block of the copied tado° programme in force now, at the home's local time.
      const schedule = home?.schedules?.zones?.[id] ?? null;
      const block = currentBlock(schedule, now, home?.timeZone);
      const v = accessory ? values.get(accessory.aid) ?? {} : {};
      const scale = accessory ? localScale(accessory.chars[HAP.targetTemp]) : null;
      const live = roomState(accessory, v);
      return { id, name: name || `Pièce ${id}`, type: 'HEATING', local: true, ...live, devices,
        manual: v[HAP.targetState] === STATE.HEAT ? true : v[HAP.targetState] === STATE.AUTO ? false : null,
        program: block ? { power: block.power, celsius: block.celsius, until: block.end, from: block.start, dayType: block.dayType } : null,
        nextBlockAt: block ? blockEnd(block, now, home?.timeZone) : null,
        programCopiedAt: home?.schedules?.copiedAt ?? null,
        resume: !!block || !!accessory?.chars[HAP.targetState]?.validValues?.includes(STATE.AUTO),
        scale, controls: { supported: !!scale, scale, modes: {} },
        controllable: live.online && !!scale && !!accessory.chars[HAP.targetState].writable,
        aid: accessory?.aid ?? null, auto: !!accessory?.chars[HAP.targetState]?.validValues?.includes(STATE.AUTO) };
    });
    this.#rooms.set(homeId, rooms);
    // The accessory id stays in the main process; the interface only needs the room fields.
    return rooms.map(({ aid, auto, ...room }) => room);
  }

  /* Real-time view of a home: the last values the bridge pushed or that were read, per room, without a request.
     Used in both modes (in cloud mode, over the cloud reading). Rooms without a thermostat are left out. */
  liveRooms(homeId) {
    this.#require();
    const values = this.link.values;
    return this.#entries(this.#home(homeId)).filter(e => e.accessory)
      .map(({ id, accessory }) => ({ id, ...roomState(accessory, values.get(accessory.aid) ?? {}) }));
  }
  // A fresh reading of every value, queued with the interface and the autopilot.
  poll() { return this.#exclusive(async () => { this.#require(); await this.link.read(); }); }
  // The room map stored with the pairing changes after a cloud reading: take it again.
  async reload() {
    if (!this.#record) return;
    const record = await this.store.load();
    if (record && this.#record) this.#record = record;
  }

  // Heating rooms of a home with their thermostat (leader first), or every thermostat when no map is known.
  #entries(home) {
    const accessories = this.link.accessories;
    const bySerial = new Map(accessories.map(a => [a.serial, a]));
    return home
      ? home.zones.filter(z => z.type === 'HEATING').map(zone => ({ id: zone.id, name: zone.name,
        accessory: bySerial.get(zone.leader) ?? zone.serials.map(s => bySerial.get(s)).find(Boolean) ?? null,
        // The room's devices from the stored map; whether each is reachable over HomeKit.
        devices: zone.serials.map(serial => ({ serial, leader: serial === zone.leader, homekit: bySerial.has(serial) })) }))
      : accessories.map(a => ({ id: a.aid, name: a.name || a.serial, accessory: a,
        devices: [{ serial: a.serial, leader: true, homekit: true }] }));
  }

  async history() { throw new ProtocolError('LOCAL_UNSUPPORTED'); }

  command(homeId, generation, roomId, command) {
    return this.#exclusive(() => this.#command(homeId, generation, roomId, command));
  }
  async #command(homeId, generation, roomId, command) {
    this.#require();
    if (generation !== 'CLASSIC') throw new ProtocolError('LOCAL_GENERATION');
    const room = this.#rooms.get(homeId)?.find(r => r.id === roomId);
    if (!room?.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    if (command?.action === 'resume') {
      // With a programme copy: apply the block in force (a manual setting that tado° ends at the next block).
      // Without one: the thermostat's own automatic mode, only when the bridge offers it.
      const plan = this.resumePlan(homeId, roomId);
      return this.link.write(room.aid, plan.changes);
    }
    if (command?.action !== 'set') throw new ProtocolError('INVALID_COMMAND');
    if (command.power === 'OFF') return this.link.write(room.aid, [[HAP.targetState, STATE.OFF]]);
    if (command.power !== 'ON') throw new ProtocolError('INVALID_POWER');
    const { celsius } = temperature(command.temperature, room.scale);
    return this.link.write(room.aid, [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, celsius]]);
  }

  /* What "Programme" would send for a room, computed again at confirmation time from the copy. */
  resumePlan(homeId, roomId) {
    this.#require();
    const room = this.#rooms.get(homeId)?.find(r => r.id === roomId);
    if (!room?.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const home = this.#record.homes.find(h => h.id === homeId);
    const block = currentBlock(home?.schedules?.zones?.[roomId] ?? null, this.now(), home?.timeZone);
    if (block?.power === 'OFF') return { block, changes: [[HAP.targetState, STATE.OFF]] };
    if (block) return { block, changes: [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, fit(room.scale, block.celsius)]] };
    if (room.auto) return { block: null, changes: [[HAP.targetState, STATE.AUTO]] };
    throw new ProtocolError('LOCAL_RESUME_UNSUPPORTED');
  }

  /* Autopilot write: a heating setting decided locally.
     Returns what was sent, setpoint brought onto the bridge's step and bounds. */
  setRoom(homeId, roomId, { power, celsius }, stillNeeded = () => true) {
    return this.#exclusive(async () => {
      const room = this.#rooms.get(homeId)?.find(r => r.id === roomId);
      if (!stillNeeded(room)) return null;
      this.#require();
      if (!room?.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
      if (power === 'OFF') {
        await this.link.write(room.aid, [[HAP.targetState, STATE.OFF]]);
        return { power: 'OFF', celsius: null };
      }
      if (power !== 'ON' || !Number.isFinite(celsius)) throw new ProtocolError('INVALID_TEMPERATURE');
      const value = fit(room.scale, celsius);
      await this.link.write(room.aid, [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, value]]);
      return { power: 'ON', celsius: value };
    });
  }

  /* The end of a temperature kept for a limited time: back to the programme, as with "Programme" on the card. Without
     a copy or an automatic mode to go back to, the temperature chosen stays as a plain setpoint (null: the room stays
     off). */
  resumeRoom(homeId, roomId, celsius, stillNeeded = () => true) {
    return this.#exclusive(async () => {
      if (!stillNeeded()) return null;
      this.#require();
      const room = this.#rooms.get(homeId)?.find(r => r.id === roomId);
      let plan;
      try { plan = this.resumePlan(homeId, roomId); } catch (error) {
        if (error?.code !== 'LOCAL_RESUME_UNSUPPORTED') throw error;
        if (!Number.isFinite(celsius)) return { power: 'OFF', celsius: null };
        const value = fit(room.scale, celsius);
        plan = { block: { power: 'ON', celsius: value }, changes: [[HAP.targetState, STATE.HEAT], [HAP.targetTemp, value]] };
      }
      await this.link.write(room.aid, plan.changes);
      return { power: plan.block?.power ?? 'ON', celsius: plan.block?.celsius ?? null };
    });
  }

  roomName(homeId, roomId) { return this.#rooms.get(homeId)?.find(r => r.id === roomId)?.name ?? ''; }
  homeName(homeId) {
    const home = this.#record?.homes.find(h => h.id === homeId);
    return home?.name || (homeId === UNMAPPED_HOME ? this.#record?.bridge.name || 'Bridge tado°' : `Maison ${homeId}`);
  }

  // The copied programme of a room, for the read-only viewer (no request).
  roomSchedule(homeId, roomId) {
    const home = this.home(homeId);
    const zone = home?.schedules?.zones?.[roomId];
    if (!zone) throw new ProtocolError('SCHEDULE_NOT_LOADED');
    return { timetable: zone.timetable, blocks: zone.blocks, source: 'copy', readAt: home.schedules.copiedAt, timeZone: home.timeZone ?? null };
  }

  // The copied programme of a home (null when none), for the autopilot.
  home(homeId) { return this.#record?.homes.find(h => h.id === homeId) ?? null; }

  #require() { if (!this.#record || !this.link.connected) throw new ProtocolError('LOCAL_NOT_CONNECTED'); }
  #home(homeId) {
    if (!Number.isSafeInteger(homeId)) throw new ProtocolError('INVALID_ID');
    if (!this.#record.homes.length && homeId === UNMAPPED_HOME) return null;
    const home = this.#record.homes.find(h => h.id === homeId);
    if (!home) throw new ProtocolError('HOME_NOT_ALLOWED');
    return home;
  }
}
