import { readFile, rename, writeFile } from 'node:fs/promises';
import { fit, UNMAPPED_HOME } from './local.mjs';
import { temperature } from './settings.mjs';
import { ProtocolError } from './transport.mjs';
import { roomProgram } from './room-program.mjs';

/* Local autopilot: runs while Tado° Manager drives the bridge over HomeKit and applies the copied tado° programmes
   or keeps selected rooms within their temperature ranges. Window detection can pause either mode,
   with frost protection when the decision would leave the heat off. Away caps the setpoints of both modes;
   when a cloud reading says the home is away, the range hands the room back to tado° instead.
   Past the upper threshold, a range switches the heat off or, with the safety setpoint option (on by default),
   sets a setpoint half a degree below the lower threshold, so tado° still holds the room if Tado° Manager stops
   or reads it late.
   A manual change lasts until the next block or heating phase, respectively, and at most 2 hours under a range:
   the manual setting itself can keep the room from ever reaching the other threshold.
   A range can have an end (until): then it is dropped and the room goes back to its programme.
   A fixed temperature chosen on the card (fixed) is held the same way for its duration: the bridge alone would end it
   by the room's own tado° setting. It is sent again when tado° ended it, and given up when someone changed it.
   A failed write is not replayed blindly: the state is read again at the next pass and the setting is sent
   again only if the room still differs, at most every 5 minutes. */

// enabled: run copied programmes in local mode. failover: take over when internet is cut.
export const DEFAULTS = Object.freeze({ enabled: false, failover: false, away: false, awayCelsius: 16, openWindow: false, safetySetpoint: true,
  ranges: Object.freeze({}), fixed: Object.freeze({}), programs: Object.freeze({}), deltas: Object.freeze({}) });
// A range is set as a temperature (the room's card) plus or minus a delta (the settings, per room).
export const DEFAULT_DELTA = 0.5;
export const validDelta = delta => Number.isFinite(delta) && delta >= 0.1 && delta <= 5 && Math.abs(delta * 10 - Math.round(delta * 10)) < 1e-6;
export const rangeAround = (celsius, delta) => ({ min: Number((celsius - delta).toFixed(2)), max: Number((celsius + delta).toFixed(2)) });
export const recentred = (range, delta) => ({ ...range, ...rangeAround((range.min + range.max) / 2, delta) });
// A range without an end, or whose end has not come.
export const liveRange = (range, now) => !!range && !(range.until <= now);
// After a command, the time for the bridge to show it.
const SETTLE_MS = 2 * 60000;
const FROST = { below: 5, celsius: 7 };
// How far below the lower threshold the safety setpoint of the idle phase sits.
const SAFETY_MARGIN = 0.5;
const WINDOW = { drop: 1.5, withinMs: 10 * 60000, offMs: 15 * 60000 };
const RETRY_MS = 5 * 60000;
const MANUAL_MS = 2 * 60 * 60000;
const roomKey = (home, room) => `${home}:${room}`;

function validRange(range) {
  return Number.isFinite(range?.min) && Number.isFinite(range?.max) && range.min < range.max;
}

export function validRangeForRoom(range, room) {
  if (!validRange(range)) return false;
  try {
    temperature(range.min, room.scale);
    temperature(range.max, room.scale);
    return true;
  } catch {
    return false;
  }
}

export function validateRoomRange(range, room) {
  if (!room?.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
  if (!validRangeForRoom(range, room)) throw new ProtocolError('INVALID_TEMPERATURE_RANGE');
}

// A schedule as it can run in this room: valid slots, and thresholds the thermostat accepts.
export function checkRoomProgram(room, program) {
  const value = roomProgram(program);
  if (!room?.controllable || room.type !== 'HEATING') throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
  for (const { celsius, delta } of value.slots) {
    temperature(celsius, room.scale);
    if (delta !== null) validateRoomRange(rangeAround(celsius, delta), room);
  }
  return value;
}

export function validSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  const ranges = {};
  for (const [key, range] of Object.entries(v.ranges ?? {})) {
    const [home, room] = key.split(':').map(Number);
    if (!Number.isSafeInteger(home) || !Number.isSafeInteger(room) || key !== roomKey(home, room) || !validRange(range)) continue;
    if (home === UNMAPPED_HOME && (typeof range.serial !== 'string' || !range.serial)) continue;
    ranges[key] = { min: range.min, max: range.max, ...(Number.isFinite(range.until) ? { until: range.until } : {}),
      ...(home === UNMAPPED_HOME ? { serial: range.serial } : {}),
      ...(['CLASSIC', 'LINE_X'].includes(range.generation) ? { generation: range.generation } : {}) };
  }
  const fixed = {};
  for (const [key, hold] of Object.entries(v.fixed ?? {})) {
    if (!/^\d+:\d+$/.test(key) || ranges[key] || !(hold?.power === 'OFF' || (hold?.power === 'ON' && Number.isFinite(hold.celsius)))) continue;
    if (key.startsWith(`${UNMAPPED_HOME}:`) && (typeof hold.serial !== 'string' || !hold.serial)) continue;
    fixed[key] = { power: hold.power, celsius: hold.power === 'ON' ? hold.celsius : null, at: Number.isFinite(hold.at) ? hold.at : 0,
      ...(Number.isFinite(hold.until) ? { until: hold.until } : {}), ...(typeof hold.serial === 'string' ? { serial: hold.serial } : {}) };
  }
  const programs = {};
  for (const [key, program] of Object.entries(v.programs ?? {})) {
    if (!/^[1-9]\d*:[1-9]\d*$/.test(key) || !['CLASSIC', 'LINE_X'].includes(program?.generation)) continue;
    try { programs[key] = { ...roomProgram(program), generation: program.generation }; } catch { /* ignore invalid saved rules */ }
  }
  const deltas = Object.fromEntries(Object.entries(v.deltas ?? {})
    .filter(([key, delta]) => /^\d+:\d+$/.test(key) && validDelta(delta)));
  return { enabled: v.enabled === true, failover: v.failover === true, away: v.away === true, openWindow: v.openWindow === true,
    safetySetpoint: v.safetySetpoint !== false,
    ranges, fixed, programs, deltas,
    awayCelsius: Number.isFinite(v.awayCelsius) && v.awayCelsius >= 5 && v.awayCelsius <= 20
      ? Math.round(v.awayCelsius * 2) / 2 : DEFAULTS.awayCelsius };
}

export class SettingsFile {
  constructor({ file }) { this.file = file; }
  async load() {
    try { return validSettings(JSON.parse(await readFile(this.file, 'utf8'))); } catch { return { ...DEFAULTS }; }
  }
  async save(settings) {
    const valid = validSettings(settings);
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify(valid), { mode: 0o600 });
    await rename(temporary, this.file);
    return valid;
  }
}

// The safety setpoint of the idle phase, on the room's step and never above lower threshold − margin
// (clamped to the room's lowest setpoint). Away caps it like the heating setpoint.
export function safetyCelsius(range, scale, { away = false, awayCelsius = DEFAULTS.awayCelsius } = {}) {
  const target = Math.min(range.min - SAFETY_MARGIN, away ? awayCelsius : Infinity);
  const value = fit(scale, target);
  return value > target + 1e-9 ? fit(scale, value - (scale.step ?? 0.1)) : value;
}

const same = (room, want) => (want.power === 'OFF' ? room.power === 'OFF'
  : room.power === 'ON' && Number.isFinite(room.target) && Math.abs(room.target - want.celsius) < (room.scale?.step ?? 0.1) / 2 + 1e-9);

// What a room should be set to now, and why. null: nothing to decide (no programme copy).
export function decide(room, { settings, windowOpen, range = null }) {
  let want = null;
  if (windowOpen) want = { power: 'OFF', celsius: null, reason: 'fenetre' };
  else if (range) want = range;
  else if (room.program) {
    want = room.program.power === 'OFF' ? { power: 'OFF', celsius: null, reason: 'programme' }
      : { power: 'ON', celsius: room.program.celsius, reason: 'programme' };
    if (settings.away) {
      want = want.power === 'OFF' ? { ...want, reason: 'absence' }
        : { power: 'ON', celsius: Math.min(want.celsius, settings.awayCelsius), reason: 'absence' };
    }
  }
  if (want?.power === 'OFF' && Number.isFinite(room.current) && room.current < FROST.below) {
    want = { power: 'ON', celsius: FROST.celsius, reason: 'hors-gel' };
  }
  return want;
}

export class Autopilot {
  #timer = null;
  #running = null;
  #updates = Promise.resolve();
  #generation = 0;
  #rooms = new Map();
  #readings = new Map();
  #windows = new Map();
  #status = { lastRun: null, error: null, actions: 0 };
  // rangeHistory: where the thresholds applied at each pass are recorded; rangeHoldMs: how long such a record stands
  // (an unchanged range is written every 5 minutes, at the first pass after that: the margin avoids holes in the band).
  constructor({ local, journal, history, rangeHistory, rangeHoldMs = 7 * 60000, settings, now = () => Date.now(), intervalMs = 60000 }) {
    Object.assign(this, { local, journal, history, rangeHistory, rangeHoldMs, settingsFile: settings, now, intervalMs });
    this.settings = { ...DEFAULTS };
    // Set by the main process while internet is cut: the programmes are applied even if `enabled` is off.
    this.outage = false;
  }
  get programmes() { return this.outage ? this.settings.failover : this.settings.enabled; }
  get driving() {
    return this.programmes || Object.values(this.settings.fixed ?? {}).some(hold => liveRange(hold, this.now())) || ((!this.outage || this.settings.failover) && Object.values(this.settings.ranges).some(range => liveRange(range, this.now())));
  }

  async start() {
    const generation = this.#generation;
    await this.load();
    if (this.#timer) return;
    await this.history?.prune(this.now()).catch(() => {});
    await this.rangeHistory?.prune(this.now()).catch(() => {});
    if (generation !== this.#generation || this.#timer) return;
    this.#timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.#timer.unref?.();
    // The first pass is awaited: once started, the bridge already follows the decision in force.
    await this.tick({ refresh: true });
  }
  stop() {
    this.#generation++;
    clearInterval(this.#timer); this.#timer = null;
    this.#rooms.clear(); this.#readings.clear(); this.#windows.clear();
  }
  load() {
    return this.#queueSettings(async () => {
      this.settings = await this.settingsFile.load();
      return this.settings;
    });
  }
  // Always merged into what is on disk, so a change made while the autopilot is stopped keeps the rest.
  async update(patch) {
    const { away } = this.settings;
    const settings = await this.#update(saved => ({ ...saved, ...patch }));
    // Leaving or coming back ends the manual commands held under a range.
    if (settings.away !== away) for (const state of this.#rooms.values()) state.manualPhase = null;
    return settings;
  }

  updateRange(home, room, range, generation) {
    if (range !== null) validateRoomRange(range, room);
    const serial = home === UNMAPPED_HOME ? room.devices?.[0]?.serial : null;
    if (range !== null && home === UNMAPPED_HOME && !serial) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const key = roomKey(home, room.id);
    return this.#update(settings => {
      const ranges = { ...settings.ranges };
      if (range === null) delete ranges[key];
      else ranges[key] = { min: range.min, max: range.max, ...(Number.isFinite(range.until) ? { until: range.until } : {}), ...(serial ? { serial } : {}),
        ...(generation ? { generation } : {}) };
      const fixed = { ...settings.fixed };
      delete fixed[key];
      return { ...settings, ranges, fixed };
    }, key);
  }
  // Holds a fixed temperature, or off, over HomeKit: the command itself was just sent.
  updateFixed(home, room, { power, celsius = null, until = null }) {
    const serial = home === UNMAPPED_HOME ? room.devices?.[0]?.serial : null;
    const key = roomKey(home, room.id);
    return this.#update(settings => {
      const ranges = { ...settings.ranges };
      delete ranges[key];
      return { ...settings, ranges, fixed: { ...settings.fixed, [key]: { power, celsius, until, at: this.now(), ...(serial ? { serial } : {}) } } };
    }, key);
  }
  // Back on the cloud, which is the reference again: what was chosen locally no longer holds.
  async clearFixed() {
    if (Object.keys((await this.load()).fixed ?? {}).length) await this.#update(settings => ({ ...settings, fixed: {} }));
  }
  // The end of a range or of a fixed temperature: forget it, unless it was set again meanwhile.
  #drop(kind, key, { until, at }) {
    return this.#update(settings => {
      const kept = { ...settings[kind] };
      if (kept[key]?.until === until && kept[key]?.at === at) delete kept[key];
      return { ...settings, [kind]: kept };
    }, key);
  }
  dropRange(key, until) { return this.#drop('ranges', key, { until }); }
  // Decide afresh for a room: nothing it was told before holds.
  forget(home, room) { this.#rooms.delete(roomKey(home, room)); }

  updateProgram(home, room, program, generation) {
    const value = program === null ? null : checkRoomProgram(room, program);
    const key = roomKey(home, room.id);
    return this.#update(settings => {
      const programs = { ...settings.programs };
      if (value) programs[key] = { ...value, generation };
      else delete programs[key];
      return { ...settings, programs };
    }, key);
  }

  delta(home, room) { return this.settings.deltas?.[roomKey(home, room)] ?? DEFAULT_DELTA; }
  // A new delta keeps the temperature chosen on the card: an active range moves around it.
  updateDelta(home, room, delta) {
    if (!validDelta(delta)) throw new ProtocolError('INVALID_PARAMETER');
    const key = roomKey(home, room);
    return this.#update(settings => ({ ...settings, deltas: { ...settings.deltas, [key]: delta },
      ranges: settings.ranges[key] ? { ...settings.ranges, [key]: recentred(settings.ranges[key], delta) } : settings.ranges }), key);
  }
  // What the last pass did with the slot in force of a room.
  slotStatus(key) { return this.#rooms.get(key)?.slotStatus ?? 'waiting'; }
  // The last setting the range sent to a room, if any.
  sent(home, room) {
    const sent = this.#rooms.get(roomKey(home, room))?.sent;
    return sent ? { power: sent.power, celsius: sent.celsius } : null;
  }

  #update(change, key) {
    return this.#queueSettings(async () => {
      this.settings = await this.settingsFile.save(change(await this.settingsFile.load()));
      if (key) this.#rooms.delete(key);
      if (!this.settings.openWindow) this.#windows.clear();
      return this.settings;
    });
  }

  #queueSettings(work) {
    const task = this.#updates.then(work);
    this.#updates = task.catch(() => {});
    return task;
  }
  status() {
    const now = this.now();
    const rangeStates = Object.fromEntries(Object.keys(this.settings.ranges).map(key => [
      key, this.#status.error || !this.local.connected ? 'waiting' : this.#rooms.get(key)?.rangeStatus ?? 'waiting',
    ]));
    return { ...this.#status, settings: this.settings, rangeStates, running: !!this.#timer, outage: this.outage, driving: this.driving,
      windows: [...this.#windows].filter(([, until]) => until > now).map(([key, until]) => ({ room: key, until })) };
  }

  // A command made by hand in local mode stands until the next decision change, like in tado°.
  // The next pass adopts the decision in force without sending it; the following change applies again.
  // set: a temperature (or off) with its own duration. Over a schedule's slot, the slot resumes when it ends; without
  // it, the room was given back to tado° and the slot stays paused.
  noteManual(homeId, roomId, { set = false } = {}) {
    const key = roomKey(homeId, roomId);
    const state = this.#rooms.get(key);
    const slotKey = this.local.timedSlot?.(key, null, this.now())?.key;
    if (slotKey && set) {
      this.#rooms.set(key, { decision: null, pending: null, hold: false, slotKey, slotStatus: 'override' });
      return;
    }
    this.#rooms.set(key, { ...state, pending: null, sent: null, hold: true, manualPhase: state?.phase ?? 'next',
      manualUntil: this.now() + MANUAL_MS, manualSlot: slotKey,
      slotKey: slotKey ?? state?.slotKey, ...(state?.rangeStatus ? { rangeStatus: 'manual' } : {}) });
  }

  async tick({ refresh = false } = {}) {
    const generation = this.#generation;
    if (this.#running) {
      if (!refresh) return this.#running;
      await this.#running;
      if (generation === this.#generation) return this.tick();
      return;
    }
    if (!this.local.connected) return;
    this.#running = this.#tick(generation);
    try { await this.#running; } finally { this.#running = null; }
  }

  async #tick(generation) {
    const now = this.now();
    const active = () => generation === this.#generation;
    const seenRanges = new Set();
    try {
      for (const home of await this.local.homes()) {
        if (!active()) return;
        const rooms = await this.local.snapshot(home.id, home.generation ?? 'CLASSIC');
        const flags = {}, applied = {};
        for (const room of rooms) {
          if (!active()) return;
          const key = roomKey(home.id, room.id);
          const configured = this.settings.ranges[key];
          const live = liveRange(configured, now);
          if (configured && !live && !(await this.#endRange(home.id, room, key, configured, now, active))) continue;
          const hold = this.settings.fixed?.[key];
          if (hold && !liveRange(hold, now) && !(await this.#endRange(home.id, room, key, hold, now, active))) continue;
          const fixed = hold && liveRange(hold, now) && (!hold.serial || hold.serial === room.devices?.[0]?.serial) ? hold : null;
          const slot = this.local.timedSlot?.(key, room, now);
          const range = slot && slot.delta !== null ? rangeAround(slot.celsius, slot.delta) : live && (!this.outage || this.settings.failover)
            && (!configured.serial || configured.serial === room.devices?.[0]?.serial) ? configured : null;
          if (range) { seenRanges.add(key); applied[room.id] = { min: range.min, max: range.max,
            ...(!slot && range.until ? { until: range.until } : {}),
            ...(slot ? { until: now + this.local.slotSeconds(key, slot.key, now) * 1000 } : {}) }; }
          const drive = !!slot || !!range || !!fixed || this.programmes;
          const windowOpen = drive && this.#window(key, room, now);
          flags[room.id] = { away: drive && this.settings.away, window: windowOpen };
          if (fixed) await this.#applyFixed(home.id, room, key, fixed, windowOpen, now, active);
          else if (range || (drive && room.controllable)) await this.#apply(home.id, room, key, range, windowOpen, now, active, slot);
        }
        if (!active()) return;
        await this.history?.record(home.id, rooms, flags, now).catch(() => {});
        await this.rangeHistory?.record(home.id, applied, now, this.rangeHoldMs).catch(() => {});
      }
      if (active()) {
        for (const [key, state] of this.#rooms) {
          if (state.rangeStatus && !seenRanges.has(key)) state.rangeStatus = 'waiting';
        }
        this.#status = { ...this.#status, lastRun: now, error: null };
      }
    } catch (error) {
      if (active()) this.#status = { ...this.#status, lastRun: now, error: error?.code ?? 'INTERNAL_ERROR' };
    }
  }

  // A fixed temperature chosen on the card, until its end.
  async #applyFixed(homeId, room, key, fixed, windowOpen, now, active) {
    if (!room.controllable) return;
    const state = this.#rooms.get(key) ?? { decision: null, pending: null, hold: false };
    this.#rooms.set(key, state);
    const want = decide(room, { settings: this.settings, windowOpen,
      range: { power: fixed.power, celsius: fixed.power === 'ON' ? fit(room.scale, fixed.celsius) : null, reason: 'manuel' } });
    if (same(room, want)) { Object.assign(state, { sent: want, pending: null, changed: false }); return; }
    if (now - fixed.at < SETTLE_MS && want.reason === 'manuel') return;
    if (want.reason === 'manuel' && !(state.sent && same(room, state.sent))) {
      // Ended by tado°: the thermostat is back on its programme. Unknown without a copy: held, as a range is.
      const ended = room.homekitMode === 'AUTO' || (room.program
        ? same(room, { power: room.program.power, celsius: room.program.power === 'ON' ? fit(room.scale, room.program.celsius) : null }) : !room.resume);
      if (!ended) {
        // Changed on the thermostat or in the tado° app: it wins. Seen twice, as blocks may change at that moment.
        if (state.changed) await this.#drop('fixed', key, fixed); else state.changed = true;
        return;
      }
    }
    state.changed = false;
    if (state.pending !== null && now - state.pending < RETRY_MS) return;
    const entry = { home: homeId, room: room.id, name: room.name, reason: want.reason };
    try {
      const sent = await this.local.setRoom(homeId, room.id, want, () => active() && this.#rooms.get(key) === state);
      if (!sent) return;
      Object.assign(state, { sent: want, pending: null });
      this.#status.actions++;
      await this.journal.add({ ...entry, ...sent }).catch(() => {});
    } catch (error) {
      state.pending = now;
      await this.journal.add({ ...entry, power: want.power, celsius: want.celsius, ok: false, error: error?.code ?? 'INTERNAL_ERROR' }).catch(() => {});
    }
  }

  /* The end of a range, or of a fixed temperature, over HomeKit. When the copied programmes are applied, this same pass sends the block in force;
     otherwise the room goes back to its programme here, unless the setting found is not the range's.
     false: not done yet, tried again later. In the cloud, the range's last command expires by itself. */
  async #endRange(homeId, room, key, range, now, active) {
    const state = this.#rooms.get(key) ?? { decision: null, pending: null, hold: false };
    const replaced = range.serial && range.serial !== room.devices?.[0]?.serial;
    const fixed = !!range.power, kind = fixed ? 'fixed' : 'ranges';
    if (this.local.resumeRoom && !this.programmes && (fixed || !this.outage) && !replaced) {
      if (!room.controllable || (state.endFailed && now - state.endFailed < RETRY_MS)) return false;
      const { away, awayCelsius } = this.settings;
      const sent = fixed ? [{ power: range.power, celsius: range.power === 'ON' ? fit(room.scale, range.celsius) : null }] : [{ power: 'ON', celsius: fit(room.scale, away ? Math.min(range.max, awayCelsius) : range.max) }, { power: 'OFF' },
        { power: 'ON', celsius: safetyCelsius(range, room.scale, { away, awayCelsius }) }];
      if (state.sent) sent.push(state.sent);
      if (!state.manualPhase && sent.some(want => same(room, want))) {
        const entry = { home: homeId, room: room.id, name: room.name, reason: 'programme' };
        try {
          const result = await this.local.resumeRoom(homeId, room.id, fixed ? range.celsius : (range.min + range.max) / 2, active);
          if (!result) return false;
          this.#status.actions++;
          await this.journal.add({ ...entry, ...result }).catch(() => {});
        } catch (error) {
          this.#rooms.set(key, { ...state, endFailed: now });
          await this.journal.add({ ...entry, power: 'ON', celsius: null, ok: false, error: error?.code ?? 'INTERNAL_ERROR' }).catch(() => {});
          return false;
        }
      }
    }
    await this.#drop(kind, key, range);
    return true;
  }

  // Open-window heuristic: a drop of 1.5 °C within 10 minutes while the room heats.
  #window(key, room, now) {
    if (!this.settings.openWindow) return false;
    const until = this.#windows.get(key);
    if (until && until > now) return true;
    if (until) this.#windows.delete(key);
    const list = (this.#readings.get(key) ?? []).filter(([t]) => now - t <= WINDOW.withinMs);
    if (Number.isFinite(room.current)) list.push([now, room.current]);
    this.#readings.set(key, list);
    const peak = Math.max(...list.map(([, c]) => c));
    if (room.power === 'ON' && Number.isFinite(room.current) && peak - room.current >= WINDOW.drop) {
      this.#windows.set(key, now + WINDOW.offMs);
      this.#readings.set(key, []);
      return true;
    }
    return false;
  }

  async #apply(homeId, room, key, range, windowOpen, now, active, slot) {
    if (slot && this.#rooms.get(key)?.slotKey !== slot.key) this.#rooms.delete(key);
    const state = this.#rooms.get(key) ?? { decision: null, pending: null, hold: false };
    this.#rooms.set(key, state);
    if (slot) {
      state.slotKey = slot.key;
      state.slotStatus = 'waiting';
      // Do not replace a command made by hand, here or elsewhere.
      if (state.manualSlot === slot.key) { state.slotStatus = 'paused'; return; }
      if (this.local.hasOtherOverride(room, key, now)) { state.slotStatus = 'override'; return; }
      if (room.away) { await this.#release(homeId, room, key, state, active); return; }
    }
    let rangeWant = null;
    if (range) {
      if (!room.controllable || !Number.isFinite(room.current) || !validRangeForRoom(range, room)) {
        state.rangeStatus = 'waiting';
        return;
      }
      // Without a known phase, a setpoint below the lower threshold is the safety setpoint: the idle phase.
      const idle = room.power === 'OFF' || (room.power === 'ON' && Number.isFinite(room.target) && room.target < range.min);
      const phase = room.current <= range.min ? 'ON' : room.current >= range.max ? 'OFF'
        : state.phase ?? (room.power !== 'ON' && room.power !== 'OFF' ? null : idle ? 'OFF' : 'ON');
      if (phase !== 'ON' && phase !== 'OFF') { state.rangeStatus = 'waiting'; return; }
      state.phase = phase;
      if (state.manualPhase === 'next') state.manualPhase = phase;
      if (state.manualPhase !== phase || now >= state.manualUntil) state.manualPhase = null;
      if (room.away === true) { await this.#release(homeId, room, key, state, active); return; }
      const { away, awayCelsius } = this.settings;
      const reason = away ? 'absence' : 'seuils';
      rangeWant = phase === 'ON' ? { power: 'ON', reason, celsius: away ? Math.min(range.max, awayCelsius) : range.max }
        : this.settings.safetySetpoint ? { power: 'ON', reason, celsius: safetyCelsius(range, room.scale, { away, awayCelsius }) }
          : { power: 'OFF', reason, celsius: null };
    }
    const manual = range && !!state.manualPhase;
    const manualNeedsFrost = manual && room.power === 'OFF' && room.current < FROST.below;
    const input = slot && !range ? { ...room, program: { power: 'ON', celsius: slot.celsius } } : room;
    const want = decide(input, { settings: this.settings, windowOpen,
      range: manualNeedsFrost ? { power: 'OFF' } : rangeWant });
    if (!want) return;
    if (range && want.power === 'ON') want.celsius = fit(room.scale, want.celsius);
    const block = range ? '' : `${room.program?.dayType}|${room.program?.from}`;
    const decision = `${want.reason}|${block}|${want.power}|${want.celsius}`;
    if (range) {
      const held = manual && want.reason === rangeWant.reason;
      state.rangeStatus = held ? 'manual' : want.reason === 'fenetre' ? 'window'
        : want.reason === 'hors-gel' ? 'frost' : want.reason === 'absence' ? 'away' : state.phase === 'ON' ? 'heating' : 'idle';
      if (held) return;
    } else {
      if (state.hold) { Object.assign(state, { decision, pending: null, hold: false }); return; }
      if (!slot && state.decision === decision && state.pending === null) return;
    }
    if (state.decision !== decision) state.pending = null;
    state.decision = decision;
    const command = `${want.power}|${want.celsius}`;
    const failures = range ? state.failures ??= new Map() : null;
    const heatMode = !range || want.power === 'OFF' || !room.homekitMode || room.homekitMode === 'HEAT';
    if (heatMode && same(room, want) && (!(range || slot) || (this.local.rangeMatches?.(room, now, slot, key) ?? true))) {
      state.pending = null;
      state.slotStatus = 'running';
      failures?.delete(command);
      return;
    }
    const failedAt = range ? failures.get(command) : state.pending;
    if (failedAt != null && now - failedAt < RETRY_MS) {
      if (range) state.rangeStatus = 'retry';
      state.slotStatus = 'retry';
      return;
    }
    try {
      // Where the reading does not tell the presence (tado° X), it is asked for only before a command.
      if ((range || slot) && await this.local.away?.(homeId)) { state.rangeStatus = state.slotStatus = 'away'; return; }
      const sent = await this.local.setRoom(homeId, room.id, slot ? { ...want, slot } : want, current => active() && this.#rooms.get(key) === state
        && (!range?.serial || current?.devices?.[0]?.serial === range.serial));
      if (!sent) return;
      // The window pause replaced the manual setting: the range takes over again afterwards.
      if (windowOpen) state.manualPhase = null;
      state.sent = want;
      state.pending = null;
      state.slotStatus = 'running';
      failures?.delete(command);
      this.#status.actions++;
      await this.journal.add({ home: homeId, room: room.id, name: room.name, reason: want.reason, ...sent }).catch(() => {});
    } catch (error) {
      if (range) failures.set(command, now);
      else state.pending = now;
      state.slotStatus = 'retry';
      if (range) state.rangeStatus = 'retry';
      await this.journal.add({ home: homeId, room: room.id, name: room.name, reason: want.reason,
        power: want.power, celsius: want.celsius, ok: false, error: error?.code ?? 'INTERNAL_ERROR' }).catch(() => {});
    }
  }

  // The home is away in tado°: end the range's own command so that the room follows its away setting.
  // A command made by hand or in the tado° app is left alone.
  async #release(homeId, room, key, state, active) {
    state.rangeStatus = state.slotStatus = 'away';
    // Also the command of a previous run, or of the schedule before it was edited.
    const own = this.local.owns?.(room, key, this.now()) || (state.sent && room.manual && same(room, state.sent));
    if (!own) { state.sent = null; return; }
    const entry = { home: homeId, room: room.id, name: room.name, reason: 'absence', power: 'ON', celsius: null };
    try {
      if (!(await this.local.release(homeId, room.id, () => active() && this.#rooms.get(key) === state))) return;
      state.sent = null;
      this.#status.actions++;
      await this.journal.add(entry).catch(() => {});
    } catch (error) {
      await this.journal.add({ ...entry, ok: false, error: error?.code ?? 'INTERNAL_ERROR' }).catch(() => {});
    }
  }
}
