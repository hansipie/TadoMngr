import { Autopilot } from './autopilot.mjs';
import { ProtocolError } from './transport.mjs';
import { activeRoomSlot, slotLeaseSeconds } from './room-program.mjs';

const MINUTE = 60000;
export const CLOUD_RANGE_INTERVAL = 15 * MINUTE;
const LOW_QUOTA_INTERVAL = 30 * MINUTE;
const LEASE_SECONDS = 5400;
const SLOT_SEND_MARGIN = 5;
// Bridge values older than this are not used: the live feed reads everything at least every 5 minutes.
const BRIDGE_FRESH = 10 * MINUTE;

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

  constructor({ client, quota, settings, journal, rangeHistory, connected, homeIds, bridge = () => null, now = Date.now }) {
    // bridge(home): the live feed's { source, updatedAt, rooms }, without any request.
    Object.assign(this, { client, quota, connected, homeIds, bridge, now });
    const cloud = this;
    // A recorded range stands until two slow passes have gone by: the band stops if the cloud pilot stops.
    this.pilot = new Autopilot({ settings, journal, now, rangeHistory, rangeHoldMs: 2 * LOW_QUOTA_INTERVAL, local: {
      get connected() { return cloud.connected(); },
      homes: () => this.#homes(),
      snapshot: (home, generation) => this.#snapshot(home, generation),
      setRoom: async (home, room, { power, celsius, slot }, stillNeeded) => {
        const key = `${home}:${room}`;
        const program = this.pilot.settings.programs?.[key];
        const remaining = () => slotLeaseSeconds(program, this.now(), slot.key, LEASE_SECONDS);
        const seconds = slot ? Math.min(LEASE_SECONDS, remaining() - SLOT_SEND_MARGIN) : LEASE_SECONDS;
        if (seconds < 60) return null;
        const command = { action: 'set', power, temperature: celsius, mode: 'TIMER', seconds };
        if (!(await this.#write(home, room, command, () => stillNeeded() && (!slot || remaining() >= seconds)))) return null;
        const until = this.now() + seconds * 1000;
        if (slot) this.#leases.set(key, { power, celsius, until });
        this.#remember(home, room, { power, target: celsius, manual: true, until });
        return { power, celsius };
      },
      release: async (home, room, stillNeeded) => {
        const sent = await this.#write(home, room, { action: 'resume' }, stillNeeded);
        if (sent) this.#remember(home, room, { manual: false, until: null });
        return sent;
      },
      slotSeconds: (key, slot, now) => slotLeaseSeconds(this.pilot.settings.programs[key], now, slot, LEASE_SECONDS),
      timedSlot: (key, _room, now) => activeRoomSlot(this.pilot.settings.programs?.[key], now),
      hasOtherOverride: (room, key, now) => {
        if (!room.manual || (Number.isFinite(room.until) && room.until <= now)) return false;
        const lease = this.#leases.get(key);
        return !lease || !Number.isFinite(room.until) || Math.abs(lease.until - room.until) > MINUTE
          || lease.power !== room.power || (lease.power === 'ON' && lease.celsius !== room.target);
      },
      away: home => this.#away(home),
      rangeMatches: (room, time, slot, key) => {
        if (!room.manual) return false;
        const minimum = this.#margin(room) + MINUTE;
        const limit = slot ? Math.min(minimum, slotLeaseSeconds(this.pilot.settings.programs[key], time, slot.key, LEASE_SECONDS) * 1000
          - (SLOT_SEND_MARGIN + 2) * 1000) : minimum;
        return room.until > time + limit;
      },
    } });
  }

  #activeSlots() {
    return Object.entries(this.pilot.settings.programs ?? {}).flatMap(([key, program]) => {
      const slot = activeRoomSlot(program, this.now());
      return slot ? [`${key}=${slot.key}`] : [];
    }).join(';');
  }
  #configuredRooms() { return { ...this.pilot.settings.programs, ...this.pilot.settings.ranges }; }
  #selectedRooms() {
    return Object.entries(this.#configuredRooms()).filter(([key]) =>
      this.pilot.settings.ranges[key] || activeRoomSlot(this.pilot.settings.programs?.[key], this.now()));
  }
  get configured() { return Object.keys(this.#configuredRooms()).length > 0; }
  get ready() {
    const slots = this.#activeSlots();
    return this.configured && this.connected() && (slots !== this.#slots
      ? this.now() >= this.#blocked
      : this.#selectedRooms().length > 0 && (this.#readDue() || this.#bridged()));
  }
  status() {
    return { ...this.pilot.status(), running: this.configured && this.connected(), bridge: this.connected() && this.#bridged() };
  }
  load() { return this.pilot.load(); }
  stop() { this.#readSoon(); this.#slots = ''; this.#cache.clear(); this.#leases.clear(); this.pilot.stop(); }
  // Away or home was just chosen in the app: apply it at the next minute instead of the next reading.
  presenceChanged() { this.#readSoon(); this.#presenceChanged = true; }
  noteManual(home, room) {
    if (!this.#configuredRooms()[`${home}:${room}`]) return;
    // The remembered setting no longer holds.
    if (this.#bridged()) this.#readSoon();
    this.pilot.noteManual(home, room);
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

  async #write(home, room, command, stillNeeded) {
    const generation = this.#configuredRooms()[`${home}:${room}`]?.generation;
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
    if (!this.configured || !this.connected() || (!force && !this.ready)) return;
    const { limit, blockedUntil } = this.quota.status();
    this.#interval = limit > 200 ? CLOUD_RANGE_INTERVAL : LOW_QUOTA_INTERVAL;
    const slots = this.#activeSlots();
    this.#full = force || slots !== this.#slots || this.#readDue();
    this.#slots = slots;
    if (!this.#selectedRooms().length) return;
    if (this.#full) { this.#last = this.now(); this.#blocked = blockedUntil ?? 0; }
    this.#fresh.clear();
    this.#presence.clear();
    await this.pilot.tick({ refresh: force });
    this.#presenceChanged = false;
  }
}
