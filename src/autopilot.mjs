import { readFile, rename, writeFile } from 'node:fs/promises';

/* Local autopilot: runs while Tado° Manager drives the bridge over HomeKit and applies the copied tado° programmes
   by itself. Rules, in order of priority for each room:
     1. open window (optional, off by default): heating off for 15 minutes after a sharp temperature drop;
     2. frost guard: never leave a room off below 5 °C, heat it to 7 °C;
     3. away (manual switch): the programme's setpoint capped at the away temperature;
     4. the programme's block in force.
   A setting is sent when the decision changes (new block, away switched, window detected...), like tado°
   ends a manual command at the next block. In between, a change made by hand is left alone.
   A failed write is not replayed blindly: the state is read again at the next pass and the setting is sent
   again only if the room still differs, at most every 5 minutes. */

// enabled: drive in local mode chosen by hand. failover: take over by itself when internet is cut.
export const DEFAULTS = Object.freeze({ enabled: false, failover: false, away: false, awayCelsius: 16, openWindow: false });
const FROST = { below: 5, celsius: 7 };
const WINDOW = { drop: 1.5, withinMs: 10 * 60000, offMs: 15 * 60000 };
const RETRY_MS = 5 * 60000;

export function validSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  return { enabled: v.enabled === true, failover: v.failover === true, away: v.away === true, openWindow: v.openWindow === true,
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

const same = (room, want) => (want.power === 'OFF' ? room.power === 'OFF'
  : room.power === 'ON' && Number.isFinite(room.target) && Math.abs(room.target - want.celsius) < (room.scale?.step ?? 0.1) / 2 + 1e-9);

// What a room should be set to now, and why. null: nothing to decide (no programme copy).
export function decide(room, { settings, windowOpen }) {
  let want = null;
  if (windowOpen) want = { power: 'OFF', celsius: null, reason: 'fenetre' };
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
  #running = false;
  #rooms = new Map();
  #readings = new Map();
  #windows = new Map();
  #status = { lastRun: null, error: null, actions: 0 };
  constructor({ local, journal, history, settings, now = () => Date.now(), intervalMs = 60000 }) {
    Object.assign(this, { local, journal, history, settingsFile: settings, now, intervalMs });
    this.settings = { ...DEFAULTS };
    // Set by the main process while internet is cut: the programmes are applied even if `enabled` is off.
    this.outage = false;
  }
  get driving() { return this.settings.enabled || (this.outage && this.settings.failover); }

  async start() {
    this.settings = await this.settingsFile.load();
    if (this.#timer) return;
    await this.history?.prune(this.now()).catch(() => {});
    this.#timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.#timer.unref?.();
    // The first pass is awaited: once started, the bridge already follows the decision in force.
    await this.tick();
  }
  stop() {
    clearInterval(this.#timer); this.#timer = null;
    this.#rooms.clear(); this.#readings.clear(); this.#windows.clear();
  }
  async load() { this.settings = await this.settingsFile.load(); return this.settings; }
  // Always merged into what is on disk, so a change made while the autopilot is stopped keeps the rest.
  async update(patch) {
    this.settings = await this.settingsFile.save({ ...(await this.settingsFile.load()), ...patch });
    // Window timers and pending decisions restart from the new settings at the next pass.
    if (!this.settings.openWindow) this.#windows.clear();
    return this.settings;
  }
  status() {
    const now = this.now();
    return { ...this.#status, settings: this.settings, running: !!this.#timer, outage: this.outage, driving: this.driving,
      windows: [...this.#windows].filter(([, until]) => until > now).map(([key, until]) => ({ room: key, until })) };
  }

  // A command made by hand in local mode stands until the next decision change, like in tado°.
  // The next pass adopts the decision in force without sending it; the following change applies again.
  noteManual(homeId, roomId) {
    const key = `${homeId}:${roomId}`;
    this.#rooms.set(key, { ...(this.#rooms.get(key) ?? { decision: null }), pending: null, hold: true });
  }

  async tick() {
    if (this.#running || !this.local.connected) return;
    this.#running = true;
    const now = this.now();
    try {
      for (const home of await this.local.homes()) {
        const rooms = await this.local.snapshot(home.id, 'CLASSIC');
        const flags = {};
        for (const room of rooms) {
          const key = `${home.id}:${room.id}`;
          const windowOpen = this.#window(key, room, now);
          flags[room.id] = { away: this.driving && this.settings.away, window: windowOpen };
          if (this.driving && room.controllable) await this.#apply(home.id, room, key, windowOpen, now);
        }
        await this.history?.record(home.id, rooms, flags, now).catch(() => {});
      }
      this.#status = { ...this.#status, lastRun: now, error: null };
    } catch (error) {
      this.#status = { ...this.#status, lastRun: now, error: error?.code ?? 'INTERNAL_ERROR' };
    } finally { this.#running = false; }
  }

  // Open-window heuristic: a drop of 1.5 °C within 10 minutes while the room heats.
  #window(key, room, now) {
    if (!this.driving || !this.settings.openWindow) return false;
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

  async #apply(homeId, room, key, windowOpen, now) {
    const want = decide(room, { settings: this.settings, windowOpen });
    if (!want) return;
    const decision = `${want.reason}|${room.program?.dayType}|${room.program?.from}|${want.power}|${want.celsius}`;
    const state = this.#rooms.get(key) ?? { decision: null, pending: null, hold: false };
    this.#rooms.set(key, state);
    if (state.hold) { Object.assign(state, { decision, pending: null, hold: false }); return; }
    if (state.decision === decision && !state.pending) return;
    if (state.decision !== decision) state.pending = { since: now, tried: null };
    state.decision = decision;
    if (same(room, want)) { state.pending = null; return; }
    if (state.pending.tried && now - state.pending.tried < RETRY_MS) return;
    state.pending.tried = now;
    try {
      const sent = await this.local.setRoom(homeId, room.id, want);
      state.pending = null;
      this.#status.actions++;
      await this.journal.add({ home: homeId, room: room.id, name: room.name, reason: want.reason, ...sent });
    } catch (error) {
      await this.journal.add({ home: homeId, room: room.id, name: room.name, reason: want.reason,
        power: want.power, celsius: want.celsius, ok: false, error: error?.code ?? 'INTERNAL_ERROR' }).catch(() => {});
    }
  }
}
