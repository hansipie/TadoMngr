import { Autopilot } from './autopilot.mjs';
import { ProtocolError } from './transport.mjs';

const MINUTE = 60000;
export const CLOUD_RANGE_INTERVAL = 15 * MINUTE;
const LOW_QUOTA_INTERVAL = 30 * MINUTE;
const LEASE_SECONDS = 5400;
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

  constructor({ client, quota, settings, journal, rangeHistory, connected, homeIds, bridge = () => null, now = Date.now }) {
    // bridge(home): the live feed's { source, updatedAt, rooms }, without any request.
    Object.assign(this, { client, quota, connected, homeIds, bridge, now });
    const cloud = this;
    // A recorded range stands until two slow passes have gone by: the band stops if the cloud pilot stops.
    this.pilot = new Autopilot({ settings, journal, now, rangeHistory, rangeHoldMs: 2 * LOW_QUOTA_INTERVAL, local: {
      get connected() { return cloud.connected(); },
      homes: () => this.#homes(),
      snapshot: (home, generation) => this.#snapshot(home, generation),
      setRoom: async (home, room, { power, celsius }, stillNeeded) => {
        const command = { action: 'set', power, temperature: celsius, mode: 'TIMER', seconds: LEASE_SECONDS };
        if (!(await this.#write(home, room, command, stillNeeded))) return null;
        this.#remember(home, room, { power, target: celsius, manual: true, until: this.now() + LEASE_SECONDS * 1000 });
        return { power, celsius };
      },
      release: async (home, room, stillNeeded) => {
        const sent = await this.#write(home, room, { action: 'resume' }, stillNeeded);
        if (sent) this.#remember(home, room, { manual: false, until: null });
        return sent;
      },
      away: home => this.#away(home),
      rangeMatches: (room, time) => !!room.manual && room.until > time + this.#margin(room) + MINUTE,
    } });
  }

  get configured() { return Object.keys(this.pilot.settings.ranges).length > 0; }
  get ready() { return this.configured && this.connected() && (this.#readDue() || this.#bridged()); }
  status() {
    return { ...this.pilot.status(), running: this.configured && this.connected(), bridge: this.connected() && this.#bridged() };
  }
  load() { return this.pilot.load(); }
  stop() { this.#readSoon(); this.#cache.clear(); this.pilot.stop(); }
  // Away or home was just chosen in the app: apply it at the next minute instead of the next reading.
  presenceChanged() { this.#readSoon(); this.#presenceChanged = true; }
  noteManual(home, room) {
    if (!this.pilot.settings.ranges[`${home}:${room}`]) return;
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
    return this.configured && Object.entries(this.pilot.settings.ranges).every(([key, { generation }]) => {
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
    for (const [key, { generation }] of Object.entries(this.pilot.settings.ranges)) {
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
    const x = Object.entries(this.pilot.settings.ranges)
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
    const generation = this.pilot.settings.ranges[`${home}:${room}`]?.generation;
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
    this.#full = force || this.#readDue();
    if (this.#full) { this.#last = this.now(); this.#blocked = blockedUntil ?? 0; }
    this.#fresh.clear();
    this.#presence.clear();
    await this.pilot.tick({ refresh: force });
    this.#presenceChanged = false;
  }
}
