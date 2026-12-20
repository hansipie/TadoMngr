import { readFile, rename, writeFile } from 'node:fs/promises';
import { Autopilot, liveRange } from './autopilot.mjs';
import { ProtocolError } from './transport.mjs';
import { activeRoomSlot, nextSlotChange, slotLeaseSeconds } from './room-program.mjs';

const MINUTE = 60000;
export const CLOUD_RANGE_INTERVAL = 15 * MINUTE;
const LOW_QUOTA_INTERVAL = 30 * MINUTE;
const LEASE_SECONDS = 5400;
const RETRY = 5 * MINUTE;
// A command ends a little before its slot or its range, so that tado° has let go when the next one starts.
const SLOT_SEND_MARGIN = 5;
// Bridge values older than this are not used: the live feed reads everything at least every 5 minutes.
const BRIDGE_FRESH = 10 * MINUTE;

/* The timed commands the app has in force at tado°, by room. Kept on disk: after a restart, they must not be taken for
   commands made by hand, which the schedules leave alone. */
export class LeaseFile {
  constructor({ file }) { this.file = file; }
  async load() {
    try {
      return Object.entries(JSON.parse(await readFile(this.file, 'utf8'))).filter(([key, l]) => /^\d+:\d+$/.test(key)
        && Number.isFinite(l?.until) && (l.power === 'OFF' || (l.power === 'ON' && Number.isFinite(l.celsius))));
    } catch { return []; }
  }
  async save(leases) {
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify(Object.fromEntries(leases)), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

// A temperature set on a room's card, fixed or kept within a range, goes before the room's schedule until it ends.
// The cloud uses the same range decisions as HomeKit. Its commands expire on the server
// so tado° can resume its schedule if the app stops, loses its session or runs out of quota.
// When a paired bridge gives the temperature of every configured room, the ranges are checked each minute
// with it. tado° is then read half as often (presence, commands made elsewhere) and before a command.
export class CloudRanges {
  #last = null;
  #blocked = 0;
  #full = true;
  #cache = new Map();
  #fresh = new Set();
  #interval = CLOUD_RANGE_INTERVAL;
  #presence = new Map();
  #presenceChanged = false;
  #slots = '';
  #leases = new Map();
  #takeover = new Set();
  // Commands made by hand over a slot, by room: when they end, the slot resumes.
  #overrides = new Map();

  constructor({ client, quota, settings, journal, rangeHistory, connected, homeIds, bridge = () => null, leaseFile = null, now = Date.now }) {
    // bridge(home): the live feed's { source, updatedAt, rooms }, without any request.
    Object.assign(this, { client, quota, connected, homeIds, bridge, leaseFile, now });
    const cloud = this;
    // A recorded range stands until two slow passes have gone by: the band stops if the cloud pilot stops.
    this.pilot = new Autopilot({ settings, journal, now, rangeHistory, rangeHoldMs: 2 * LOW_QUOTA_INTERVAL, local: {
      get connected() { return cloud.connected(); },
      homes: () => this.#homes(),
      snapshot: (home, generation) => this.#snapshot(home, generation),
      setRoom: async (home, room, { power, celsius, slot }, stillNeeded) => {
        const key = `${home}:${room}`;
        const program = this.pilot.settings.programs?.[key], rangeEnd = slot ? null : this.#range(key)?.until;
        const remaining = () => (slot ? slotLeaseSeconds(program, this.now(), slot.key, LEASE_SECONDS)
          : rangeEnd ? Math.floor((rangeEnd - this.now()) / 1000) : Infinity);
        const seconds = Math.min(LEASE_SECONDS, remaining() - SLOT_SEND_MARGIN);
        if (seconds < 60) return null;
        const command = { action: 'set', power, temperature: celsius, mode: 'TIMER', seconds };
        if (!(await this.#write(home, room, command, () => stillNeeded() && remaining() >= seconds))) return null;
        const until = this.now() + seconds * 1000;
        this.#takeover.delete(key);
        await this.#lease(key, { power, celsius, until, slot: !!slot });
        this.#remember(home, room, { power, target: celsius, manual: true, until });
        return { power, celsius };
      },
      release: async (home, room, stillNeeded) => {
        const sent = await this.#write(home, room, { action: 'resume' }, stillNeeded);
        if (sent) {
          await this.#lease(`${home}:${room}`, null);
          this.#remember(home, room, { manual: false, until: null });
        }
        return sent;
      },
      slotSeconds: (key, slot, now) => slotLeaseSeconds(this.pilot.settings.programs[key], now, slot, LEASE_SECONDS),
      timedSlot: (key, _room, now) => this.#slot(key, now),
      hasOtherOverride: (room, key, now) => {
        this.#overrides.delete(key);
        if (!room.manual || (Number.isFinite(room.until) && room.until <= now)) return false;
        if (this.#takeover.has(key) || this.owns(room, key, now)) return false;
        if (Number.isFinite(room.until)) this.#overrides.set(key, room.until);
        return true;
      },
      owns: (room, key, now) => this.owns(room, key, now),
      away: home => this.#away(home),
      rangeMatches: (room, time, slot, key) => {
        if (!room.manual) return false;
        const minimum = this.#margin(room) + MINUTE;
        const end = slot ? time + slotLeaseSeconds(this.pilot.settings.programs[key], time, slot.key, LEASE_SECONDS) * 1000
          : this.#range(key, time)?.until ?? Infinity;
        // A command that outlasts its slot or its range (since shortened) is sent again with the right end.
        if (room.until > end + MINUTE) return false;
        return room.until > Math.min(time + minimum, end - (SLOT_SEND_MARGIN + 2) * 1000);
      },
    } });
  }

  // Whether the manual setting tado° reports is the app's own timed command, unchanged.
  owns(room, key, now = this.now()) {
    const lease = this.#leases.get(key);
    return !!lease && room.manual === true && lease.until > now && Number.isFinite(room.until) && Math.abs(lease.until - room.until) <= MINUTE
      && lease.power === room.power && (lease.power === 'OFF' || Math.abs(lease.celsius - room.target) < 0.05);
  }
  async #lease(key, lease) {
    if (lease) this.#leases.set(key, lease);
    else if (!this.#leases.delete(key)) return;
    for (const [k, { until }] of this.#leases) if (until <= this.now()) this.#leases.delete(k);
    await this.leaseFile?.save(this.#leases).catch(() => {});
  }
  // The range of a room until its end, and the slot in force: none while a range goes before the schedule.
  #range(key, now = this.now()) {
    const range = this.pilot.settings.ranges?.[key];
    return liveRange(range, now) ? range : null;
  }
  #slot(key, now = this.now()) { return this.#range(key, now) ? null : activeRoomSlot(this.pilot.settings.programs?.[key], now); }
  // The slot in force replaces the command made by hand, once.
  takeOver(key) { if (this.#slot(key)) this.#takeover.add(key); }
  /* Back to the schedule before the end of the temperature set by hand: its slot in force applies now. Returns the state
     of the schedule; anything but "running" leaves the command made by hand in place. */
  async resumeProgram(home, id) {
    const key = `${home}:${id}`;
    this.takeOver(key);
    this.pilot.forget(home, id);
    if (this.#slot(key)) await this.tick({ force: true });
    return this.#programStates()[key] ?? null;
  }
  /* Every room back on its programme, once tado° has dropped the manual commands of these rooms: their ranges end, and
     the slots in force apply now, in one pass. Returns what was sent to the rooms whose schedule runs, by room. */
  async resumeHome(home, ids) {
    const rooms = ids.filter(id => this.#configuredRooms()[`${home}:${id}`]);
    for (const id of rooms) {
      const key = `${home}:${id}`;
      if (this.pilot.settings.ranges?.[key]) await this.pilot.updateRange(home, { id }, null);
      await this.#lease(key, null);
      this.#overrides.delete(key);
      this.takeOver(key);
      this.pilot.forget(home, id);
    }
    if (rooms.some(id => this.#slot(`${home}:${id}`))) await this.tick({ force: true });
    const states = this.#programStates();
    return new Map(rooms.filter(id => states[`${home}:${id}`] === 'running').map(id => [id, this.pilot.sent(home, id)]));
  }
  // The same with no slot in force: tado° takes the room back.
  async resumeRoom(home, id, generation) {
    const key = `${home}:${id}`;
    if (this.#slot(key)) { this.takeOver(key); return; }
    if (await this.#write(home, id, { action: 'resume' }, () => true, generation)) this.#remember(home, id, { manual: false, until: null });
    await this.#lease(key, null);
  }
  // After an edit that leaves no slot in force: tado° takes over now, not when the slot's command expires.
  async releaseSlot(home, id, generation) {
    const key = `${home}:${id}`, lease = this.#leases.get(key);
    if (!lease || lease.until <= this.now() || this.#range(key) || this.#slot(key)) return;
    const room = (await this.read(home, generation)).find(item => item.id === id);
    if (room && this.owns(room, key)) await this.#write(home, id, { action: 'resume' }, () => true, generation);
    await this.#lease(key, null);
  }
  // What each schedule does now: replaced (by a range set on the card), off (no slot in force), running, waiting, retry, away, paused or override (by hand).
  #programStates() {
    const { error } = this.pilot.status();
    return Object.fromEntries(Object.entries(this.pilot.settings.programs ?? {}).map(([key, program]) => [key,
      this.#range(key) ? 'replaced' : !activeRoomSlot(program, this.now()) ? 'off' : error ? 'retry' : !this.connected() ? 'waiting' : this.pilot.slotStatus(key)]));
  }

  // When each schedule next changes, for a temperature set "until the next slot".
  #programNext() {
    return Object.fromEntries(Object.entries(this.pilot.settings.programs ?? {}).map(([key, program]) => [key, nextSlotChange(program, this.now())]));
  }

  // The slots in force; "!" while a command made by hand holds one until a known time.
  #activeSlots(now = this.now()) {
    return Object.keys(this.pilot.settings.programs ?? {}).flatMap(key => {
      const slot = this.#slot(key, now);
      return slot ? [`${key}=${slot.key}${this.#overrides.get(key) > now ? '!' : ''}`] : [];
    }).join(';');
  }
  #configuredRooms() { return { ...this.pilot.settings.programs, ...this.pilot.settings.ranges }; }
  #selectedRooms() {
    return Object.entries(this.#configuredRooms()).filter(([key]) =>
      this.#range(key) || this.#slot(key));
  }
  get configured() { return Object.keys(this.#configuredRooms()).length > 0; }
  #endedRanges() { return Object.entries(this.pilot.settings.ranges ?? {}).filter(([, range]) => !liveRange(range, this.now())); }
  // Ranges whose end has come. Their last command ends with them; one sent before the range was shortened is cancelled.
  async #endRanges() {
    for (const [key, { until, generation }] of this.#endedRanges()) {
      await this.pilot.dropRange(key, until);
      if (!(this.#leases.get(key)?.until > this.now() + MINUTE)) continue;
      try { await this.releaseSlot(...key.split(':').map(Number), generation); } catch { /* it expires by itself */ }
    }
  }
  get ready() {
    if (this.connected() && this.#endedRanges().length) return true;
    const slots = this.#activeSlots();
    return this.configured && this.connected() && (slots !== this.#slots
      ? this.now() >= this.#blocked
      : this.#selectedRooms().length > 0 && (this.#readDue() || this.#bridged()));
  }
  status() {
    // The scheduled settings in force: what the app itself sent, as opposed to a manual command.
    const slots = Object.fromEntries([...this.#leases].filter(([, lease]) => lease.slot && lease.until > this.now()));
    return { ...this.pilot.status(), slots, programStates: this.#programStates(), programNext: this.#programNext(), running: this.configured && this.connected(), bridge: this.connected() && this.#bridged() };
  }
  async load() {
    for (const [key, lease] of await this.leaseFile?.load() ?? []) if (!this.#leases.has(key)) this.#leases.set(key, lease);
    return this.pilot.load();
  }
  stop() { this.#readSoon(); this.#slots = ''; this.#cache.clear(); this.#takeover.clear(); this.#overrides.clear(); this.pilot.stop(); }
  // Away or home was just chosen in the app: apply it at the next minute instead of the next reading.
  presenceChanged() { this.#readSoon(); this.#presenceChanged = true; }
  // set: a temperature or off, with its own duration; otherwise the room was given back to tado° (see Autopilot).
  noteManual(home, room, { set = false } = {}) {
    void this.#lease(`${home}:${room}`, null);
    this.#takeover.delete(`${home}:${room}`);
    this.#overrides.delete(`${home}:${room}`);
    if (!this.#configuredRooms()[`${home}:${room}`]) return;
    // The remembered setting no longer holds.
    if (this.#bridged()) this.#readSoon();
    this.pilot.noteManual(home, room, { set });
    // Over a slot, the next pass reads when the command ends.
    if (set) this.#slots = '';
  }

  #readSoon() { this.#last = null; this.#blocked = 0; }
  #readDue() {
    return this.#last === null
      || this.now() >= Math.max(this.#last + this.#interval * (this.#bridged() ? 2 : 1), this.#blocked);
  }
  // How long before its end a command is renewed. Between two tado° readings, the bridge passes can wait longer.
  #margin(room) {
    if (!room.bridge) return this.#interval;
    return this.#full ? LOW_QUOTA_INTERVAL : CLOUD_RANGE_INTERVAL;
  }

  // Temperatures of a home from the bridge, by room; empty when they are not recent.
  #temperatures(home) {
    const live = this.bridge(home);
    if (!live?.source || !(this.now() - live.updatedAt < BRIDGE_FRESH)) return new Map();
    return new Map(live.rooms.filter(room => room.online && Number.isFinite(room.current)).map(room => [room.id, room.current]));
  }
  // Every configured room has a recent bridge temperature and a tado° reading to complete it.
  #bridged() {
    const homes = new Map();
    const selected = this.#selectedRooms();
    return selected.length > 0 && selected.every(([key, { generation }]) => {
      const [home, room] = key.split(':').map(Number);
      if (generation !== 'CLASSIC' || !this.#cache.has(home)) return false;
      if (!homes.has(home)) homes.set(home, this.#temperatures(home));
      return homes.get(home).has(room);
    });
  }
  async #snapshot(home, generation) {
    const rooms = this.#full || !this.#cache.has(home) ? await this.#refresh(home, generation) : this.#cache.get(home);
    if (generation !== 'CLASSIC') return rooms;
    const temperatures = this.#temperatures(home);
    return rooms.map(room => (temperatures.has(room.id) ? { ...room, current: temperatures.get(room.id), bridge: true } : room));
  }
  async #refresh(home, generation) {
    // A failed reading leaves nothing to rely on: back to the cloud pace until one succeeds.
    this.#cache.delete(home);
    const rooms = await this.read(home, generation);
    this.#cache.set(home, rooms);
    this.#fresh.add(home);
    return rooms;
  }
  #remember(home, id, change) {
    const rooms = this.#cache.get(home);
    if (rooms) this.#cache.set(home, rooms.map(room => (room.id === id ? { ...room, ...change } : room)));
  }

  async #homes() {
    const ids = await this.homeIds();
    const selected = new Map();
    for (const [key, { generation }] of this.#selectedRooms()) {
      const id = Number(key.split(':')[0]);
      if (generation && ids.includes(id)) selected.set(id, { id, generation });
    }
    return [...selected.values()];
  }

  #budget(action, args) {
    // Both automated reads and writes leave the user's manual command reserve available.
    const cost = action ? this.client.cost(action, args) : { requests: 1, atLeast: false };
    if (this.quota.check(cost).reserve) throw new ProtocolError('QUOTA_RESERVE');
  }

  async read(home, generation) {
    this.#budget('rangeSnapshot', [home, generation]);
    this.quota.begin('pieces');
    try {
      const rooms = await this.client.rangeSnapshot(home, generation, () => {
        if (!this.connected()) throw new ProtocolError('NOT_CONNECTED');
        this.#budget();
        return true;
      });
      const heating = rooms.filter(room => room.type === 'HEATING');
      if (generation !== 'LINE_X' || !this.#presenceChanged) return heating;
      const away = await this.#away(home);
      return heating.map(room => ({ ...room, away }));
    } finally { this.quota.end(); }
  }

  // Classic readings already give the presence. tado° X needs one request, at most once per pass and home.
  async #away(home) {
    const x = Object.entries(this.#configuredRooms())
      .some(([key, range]) => key.startsWith(`${home}:`) && range.generation === 'LINE_X');
    if (!x) {
      // Decided from the bridge alone: read tado° before the command, once per pass.
      if (!this.#fresh.has(home)) {
        await this.#refresh(home, 'CLASSIC');
        if (this.#cache.size === 1) this.#last = this.now();
      }
      return this.#cache.get(home).some(room => room.away === true);
    }
    if (!this.#presence.has(home)) {
      this.#budget();
      this.#presence.set(home, await this.client.away(home));
    }
    return this.#presence.get(home) === true;
  }

  async #write(home, room, command, stillNeeded, generation = this.#configuredRooms()[`${home}:${room}`]?.generation) {
    if (!generation || !this.connected() || !stillNeeded()) return false;
    let sent = false;
    this.quota.begin('commandes');
    try {
      await this.client.command(home, generation, room, command, () => {
        if (!this.connected() || !stillNeeded()) return false;
        this.#budget('command', [home, generation, room]);
        sent = true;
        return true;
      });
      return sent;
    } finally { this.quota.end(); }
  }

  async tick({ force = false } = {}) {
    if (!this.configured || !this.connected()) return;
    await this.#endRanges();
    if (!force && !this.ready) return;
    const { limit, blockedUntil } = this.quota.status();
    this.#interval = limit > 200 ? CLOUD_RANGE_INTERVAL : LOW_QUOTA_INTERVAL;
    const started = this.now(), slots = this.#activeSlots();
    this.#full = force || slots !== this.#slots || this.#readDue();
    this.#slots = slots;
    if (!this.#selectedRooms().length) return;
    if (this.#full) { this.#last = this.now(); this.#blocked = blockedUntil ?? 0; }
    this.#fresh.clear();
    this.#presence.clear();
    await this.pilot.tick({ refresh: force });
    // With the commands made by hand this pass found.
    this.#slots = this.#activeSlots(started);
    // A slot that could not start is tried again soon, not at the next slow reading: it may be short.
    const { error } = this.pilot.status();
    if (slots && (error || Object.values(this.#programStates()).includes('retry'))) {
      this.#slots = '';
      this.#blocked = Math.max(this.quota.status().blockedUntil ?? 0, this.now() + (error === 'QUOTA_RESERVE' ? MINUTE : RETRY));
    }
    this.#presenceChanged = false;
  }
}
