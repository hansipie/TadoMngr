import { ProtocolError } from './transport.mjs';
import { climateSetting, controls } from './settings.mjs';
import { CommunityClient } from './community.mjs';
import { zoneSchedule } from './schedule.mjs';

export const API = Object.freeze({
  classic: 'https://my.tado.com/api/v2',
  lineX: 'https://hops.tado.com',
});

function id(value, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) throw new ProtocolError('INVALID_ID');
  return value;
}
function array(value) {
  if (!Array.isArray(value)) throw new ProtocolError('INVALID_RESPONSE');
  return value;
}
const reading = value => {
  const number = value?.celsius ?? value?.value;
  return Number.isFinite(number) ? number : null;
};
// Heating power the room's valves are asked for, 0–100 %; null when tado° gives none.
const percent = value => (Number.isFinite(value) && value >= 0 && value <= 100 ? value : null);

export function termination(mode, seconds) {
  if (!['MANUAL', 'NEXT_TIME_BLOCK', 'TADO_MODE', 'TIMER'].includes(mode)) {
    throw new ProtocolError('INVALID_TERMINATION');
  }
  if (mode === 'TIMER') {
    // Local safety limit, not a server-protocol limit established by the APK.
    if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86400) {
      throw new ProtocolError('INVALID_DURATION');
    }
    return { typeSkillBasedApp: mode, durationInSeconds: seconds };
  }
  return { typeSkillBasedApp: mode };
}

export function heatingPayload(generation, { power, temperature, mode, seconds }) {
  if (!['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_GENERATION');
  if (!['ON', 'OFF'].includes(power)) throw new ProtocolError('INVALID_POWER');
  const end = termination(mode, seconds);
  if (generation === 'LINE_X' && mode === 'TADO_MODE') throw new ProtocolError('INVALID_TERMINATION');
  if (power === 'ON' && !Number.isFinite(temperature)) throw new ProtocolError('INVALID_TEMPERATURE');
  if (generation === 'LINE_X') {
    return {
      setting: { power, temperature: power === 'ON' ? { value: temperature, precision: 0.1 } : null },
      termination: { type: end.typeSkillBasedApp,
        ...(mode === 'TIMER' ? { durationInSeconds: seconds } : {}) },
    };
  }
  return {
    setting: { type: 'HEATING', power,
      ...(power === 'ON' ? { temperature: { celsius: temperature } } : {}) },
    termination: end,
  };
}

// Home-wide actions; a boost lasts as long as tado° X's own (30 min).
export const HOME_ACTIONS = Object.freeze(['away', 'home', 'off', 'resume', 'boost']);
export const BOOST_SECONDS = 1800;
const SCHEDULE_KEEP_MS = 5 * 60000;

const HISTORY_DAYS = 366;
const pad = n => String(n).padStart(2, '0');
// The home's presence as a classic zone applies it; null when unknown.
const awayOf = state => (state?.tadoMode === 'AWAY' ? true : state?.tadoMode === 'HOME' ? false : null);
export const localDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// Accepts only a real calendar day, not in the future, within the local history window.
export function reportDate(value, now = new Date()) {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new ProtocolError('INVALID_DATE');
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (localDate(day) !== value || day > today || (today - day) / 86400000 > HISTORY_DAYS) {
    throw new ProtocolError('INVALID_DATE');
  }
  return value;
}

const instant = value => { const t = Date.parse(value); return Number.isFinite(t) ? t : null; };
// A device of a classic zone, as listed with the zones (no extra request): only plain, bounded fields.
const label = value => (typeof value === 'string' ? value.slice(0, 64) : null);
function deviceOf(device) {
  const serial = label(device?.serialNo);
  if (!serial || !/^[A-Z0-9]{6,32}$/.test(serial)) return null;
  const duties = Array.isArray(device.duties) ? device.duties.filter(d => typeof d === 'string') : [];
  return { serial, type: label(device.deviceType), firmware: label(String(device.currentFwVersion ?? '')) || null,
    battery: ['NORMAL', 'LOW'].includes(device.batteryState) ? device.batteryState : null,
    connected: typeof device.connectionState?.value === 'boolean' ? device.connectionState.value : null,
    lastSeen: instant(device.connectionState?.timestamp),
    leader: duties.includes('ZONE_LEADER'), ui: duties.includes('ZONE_UI'),
    childLock: typeof device.childLockEnabled === 'boolean' ? device.childLockEnabled : null,
    mounted: label(device.mountingState?.value),
    // Whether tado° says the device can identify itself (blink its LED or screen).
    identify: Array.isArray(device.characteristics?.capabilities) && device.characteristics.capabilities.includes('IDENTIFY') };
}
const HEAT_LEVELS = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

function points(series, value) {
  return (Array.isArray(series?.dataPoints) ? series.dataPoints : [])
    .map(p => [instant(p?.timestamp), value(p?.value)])
    .filter(([t, v]) => t !== null && Number.isFinite(v))
    .sort((a, b) => a[0] - b[0]);
}
function intervals(series, value) {
  return (Array.isArray(series?.dataIntervals) ? series.dataIntervals : [])
    .map(i => ({ from: instant(i?.from), to: instant(i?.to), value: value(i?.value) }))
    .filter(i => i.from !== null && i.to !== null && i.to > i.from && i.value !== undefined)
    .sort((a, b) => a.from - b.from);
}

// Stripe and weather values documented by the community OpenAPI spec (kritsel/tado-openapispec-v2).
const STRIPES = new Set(['HOME', 'AWAY', 'HOME_LOCATION_BASED_CONTROL_OFF', 'OPEN_WINDOW_DETECTED',
  'OVERLAY_ACTIVE', 'MEASURING_DEVICE_DISCONNECTED']);
const WEATHER = new Set(['CLOUDY', 'CLOUDY_MOSTLY', 'CLOUDY_PARTLY', 'DRIZZLE', 'FOGGY', 'NIGHT_CLEAR', 'NIGHT_CLOUDY',
  'RAIN', 'SCATTERED_RAIN', 'SCATTERED_RAIN_SNOW', 'SCATTERED_SNOW', 'SNOW', 'SUN', 'THUNDERSTORM']);
const bool = v => (typeof v === 'boolean' ? v : undefined);

/* Where a home is, from its own details: the town and the position, rounded to a hundredth of a degree (about 1 km), which
   is enough for the weather. null when tado° does not give it. The street is never kept. */
export function placeOf(home) {
  const { latitude, longitude } = home?.geolocation ?? {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const round = v => Math.round(v * 100) / 100;
  return { name: typeof home.address?.city === 'string' ? home.address.city.trim().slice(0, 100) : '', latitude: round(latitude), longitude: round(longitude) };
}

// Normalizes a v2 dayReport into plain numbers; unknown or malformed entries are dropped.
export function parseDayReport(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProtocolError('INVALID_RESPONSE');
  const measured = raw.measuredData ?? {};
  const hours = raw.hoursInDay;
  return {
    from: instant(raw.interval?.from), to: instant(raw.interval?.to),
    // 23 or 25 on daylight-saving days.
    hoursInDay: Number.isInteger(hours) && hours >= 23 && hours <= 25 ? hours : null,
    // false intervals mark periods where the room's measuring device was offline.
    connected: intervals(measured.measuringDeviceConnected, bool),
    // Room mode over the day; an unknown type is kept as OTHER rather than guessed.
    stripes: intervals(raw.stripes, v => (typeof v?.stripeType !== 'string' ? undefined
      : STRIPES.has(v.stripeType) ? v.stripeType : 'OTHER')),
    weather: {
      condition: intervals(raw.weather?.condition, v => (v && typeof v === 'object' ? {
        state: WEATHER.has(v.state) ? v.state : null,
        celsius: Number.isFinite(v.temperature?.celsius) ? v.temperature.celsius : null,
      } : undefined)),
      sunny: intervals(raw.weather?.sunny, bool),
    },
    temperature: points(measured.insideTemperature, v => v?.celsius),
    // Humidity is reported as a unit interval (0.48); tolerate percentages as well.
    humidity: points(measured.humidity, v => (Number.isFinite(v) ? (v <= 1 ? v * 100 : v) : null)),
    target: intervals(raw.settings, v => (v?.power === 'OFF' ? null
      : Number.isFinite(v?.temperature?.celsius) ? v.temperature.celsius : undefined)),
    heat: intervals(raw.callForHeat, v => HEAT_LEVELS[v]),
  };
}

const CAPABLE = ['HEATING', 'HOT_WATER', 'AIR_CONDITIONING'];

// Only fixed API origins and validated numeric resource identifiers are accepted.
export class TadoClient {
  #rooms = new Map();
  #reports = new Map();
  // Room programmes read for the viewer, kept a few minutes: reopening the viewer costs no request.
  #schedules = new Map();
  #generations = new Map();
  #capabilities = new Map();
  #homeNames = new Map();
  #timeZones = new Map();
  #zoneMaps = new Map();
  #places = new Map();
  // Called with (homeId, rooms) after each reading of the rooms' live state, to record what tado° keeps no history of.
  onRooms = null;
  constructor(auth, transport) {
    this.auth = auth; this.transport = transport;
    this.community = new CommunityClient({
      home: (homeId, generation) => this.#home(homeId, generation),
      request: (path, options) => this.#request(API.classic, path, options),
      room: (homeId, generation, roomId) => this.#rooms.get(`${homeId}:${generation}`)?.find(r => r.id === roomId),
    });
  }
  clear() {
    this.#rooms.clear(); this.#reports.clear(); this.#generations.clear(); this.#capabilities.clear(); this.#schedules.clear();
    this.#homeNames.clear(); this.#zoneMaps.clear(); this.#timeZones.clear(); this.#places.clear();
    this.community.clear();
  }

  /* Request cost of an action, computed from what is already in memory, without any network.
     { requests, atLeast } — atLeast when part of the cost is not knowable yet (first read). */
  cost(action, args = [], now = new Date()) {
    const [homeId, generation] = args;
    if (['command', 'homeAction', 'identify'].includes(action)) return { requests: 1, atLeast: false };
    if (action === 'schedule') {
      const kept = this.#schedules.get(`${homeId}:${args[2]}`);
      return { requests: kept && now.getTime() - kept.readAt < SCHEDULE_KEEP_MS ? 0 : 2, atLeast: false };
    }
    if (action === 'homes') return { requests: 1, atLeast: true };
    const rooms = this.#rooms.get(`${homeId}:${generation}`);
    if (action === 'rangeSnapshot' && rooms) return { requests: 1, atLeast: false };
    if (action === 'snapshot' || action === 'rangeSnapshot') {
      if (generation === 'LINE_X') return { requests: 1, atLeast: false };
      if (!rooms) return { requests: 2, atLeast: true };
      const missing = rooms.filter(r => CAPABLE.includes(r.type) && !this.#capabilities.has(`${homeId}:${r.id}`)).length;
      return { requests: 2 + missing, atLeast: false };
    }
    if (action === 'copy') {
      const classic = this.#rooms.get(`${homeId}:CLASSIC`);
      if (!classic) return { requests: 0, atLeast: true };
      return { requests: 3 * classic.filter(r => r.type === 'HEATING').length, atLeast: false };
    }
    if (action === 'history') {
      const date = args[2];
      if (!rooms) return { requests: 0, atLeast: true };
      const today = date === localDate(now);
      const requests = rooms.filter(r => r.type === 'HEATING'
        && (today || !this.#reports.has(`${homeId}:${generation}:${r.id}:${date}`))).length;
      return { requests, atLeast: false };
    }
    return { requests: 1, atLeast: true };
  }

  async #home(homeId, generation) {
    if (generation !== undefined && !['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_GENERATION');
    const known = this.#generations.get(homeId);
    if (known && generation !== undefined && generation !== known) throw new ProtocolError('INVALID_GENERATION');
    id(homeId);
    if (!(await this.auth.homeIds()).includes(homeId)) throw new ProtocolError('HOME_NOT_ALLOWED');
    return `/homes/${homeId}`;
  }

  async #request(base, path, { method = 'GET', body, stillNeeded = () => true } = {}) {
    const token = await this.auth.access();
    const send = access => stillNeeded() ? this.transport.send(`${base}${path}`, {
      method,
      headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }) : null;
    try { return await send(token); }
    catch (error) {
      // A GET is replayable once after refresh. Never silently replay an actuator command.
      if (error.status !== 401 || method !== 'GET') throw error;
      await this.auth.refresh(token);
      return send(await this.auth.access());
    }
  }

  async homes() {
    const ids = await this.auth.homeIds();
    const homes = [];
    for (const homeId of ids) {
      const home = await this.#request(API.classic, `/homes/${homeId}`);
      if (!home || typeof home !== 'object') throw new ProtocolError('INVALID_RESPONSE');
      const generation = home.generation === 'LINE_X' ? 'LINE_X' : 'CLASSIC';
      this.#generations.set(homeId, generation);
      const name = typeof home.name === 'string' ? home.name : `Maison ${homeId}`;
      this.#homeNames.set(homeId, name);
      // IANA zone of the home, used to read the copied programmes at the home's local time.
      if (typeof home.dateTimeZone === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(home.dateTimeZone)) {
        this.#timeZones.set(homeId, home.dateTimeZone);
      }
      this.#places.set(homeId, placeOf(home));
      homes.push({ id: homeId, name, generation });
    }
    return homes;
  }

  // Where the home is, from the last homes(): no request.
  place(homeId) { return this.#places.get(homeId) ?? null; }

  async snapshot(homeId, generation, stillNeeded) {
    if (!['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_GENERATION');
    const home = await this.#home(homeId, generation);
    let rooms;
    if (generation === 'LINE_X') {
      const raw = array(await this.#request(API.lineX, `${home}/rooms`, { stillNeeded }));
      rooms = raw.map(room => ({
        id: id(room.id), name: room.name, type: 'HEATING',
        online: room.connection?.state === 'CONNECTED',
        current: reading(room.sensorDataPoints?.insideTemperature),
        humidity: room.sensorDataPoints?.humidity?.percentage ?? null,
        target: reading(room.setting?.temperature), power: room.setting?.power,
        heatingPower: percent(room.heatingPower?.percentage),
        // When the programme starts its next block (timestamp, null when tado° gives none): the end of NEXT_TIME_BLOCK.
        nextBlockAt: instant(room.nextTimeBlock?.start ?? room.nextScheduleChange?.start),
        manual: !!room.manualControlTermination,
        // When the manual control ends (timestamp), null when it lasts until the next command or is unknown.
        until: instant(room.manualControlTermination?.projectedExpiry),
        scale: { min: 5, max: 30, step: 0.1 },
        controls: controls('HEATING', { type: 'HEATING', temperatures: { celsius: { min: 5, max: 30, step: 0.1 } } }),
      }));
    } else {
      const zones = array(await this.#request(API.classic, `${home}/zones`, { stillNeeded }));
      const states = await this.#request(API.classic, `${home}/zoneStates`, { stillNeeded });
      if (!states?.zoneStates || typeof states.zoneStates !== 'object') throw new ProtocolError('INVALID_RESPONSE');
      rooms = [];
      // Room map for the local (HomeKit) mode: which device serials belong to which zone, leader first.
      this.#zoneMaps.set(homeId, zones.map(zone => {
        const devices = Array.isArray(zone?.devices) ? zone.devices : [];
        const leader = devices.find(d => Array.isArray(d?.duties) && d.duties.includes('ZONE_LEADER'))?.serialNo;
        return { id: zone?.id, name: zone?.name, type: zone?.type, leader: typeof leader === 'string' ? leader : null,
          serials: devices.map(d => d?.serialNo).filter(s => typeof s === 'string') };
      }));
      for (const zone of zones) {
        id(zone.id, true);
        const state = states.zoneStates[zone.id];
        // Capabilities do not change during a session: read once per zone, then served from memory.
        const capsKey = `${homeId}:${zone.id}`;
        let caps = null;
        if (CAPABLE.includes(zone.type)) {
          caps = this.#capabilities.get(capsKey)?.type === zone.type ? this.#capabilities.get(capsKey).caps : undefined;
          if (caps === undefined) {
            caps = await this.#request(API.classic, `${home}/zones/${zone.id}/capabilities`, { stillNeeded });
            this.#capabilities.set(capsKey, { type: zone.type, caps });
          }
        }
        const climateControls = controls(zone.type, caps);
        rooms.push({ id: zone.id, name: zone.name, type: zone.type,
          online: state?.link?.state === 'ONLINE',
          current: reading(state?.sensorDataPoints?.insideTemperature),
          humidity: state?.sensorDataPoints?.humidity?.percentage ?? null,
          target: reading(state?.setting?.temperature), power: state?.setting?.power,
          heatingPower: percent(state?.activityDataPoints?.heatingPower?.percentage),
          // When the programme starts its next block (timestamp, null when tado° gives none): the end of NEXT_TIME_BLOCK.
          nextBlockAt: instant(state?.nextTimeBlock?.start ?? state?.nextScheduleChange?.start),
          manual: !!state?.overlay, scale: climateControls.scale, controls: climateControls,
          // When the manual command ends (timestamp), null when it lasts until the next command or is unknown.
          until: instant(state?.overlay?.termination?.projectedExpiry ?? state?.overlay?.termination?.expiry),
          // The devices of the zone, from the zone list already read.
          devices: (Array.isArray(zone.devices) ? zone.devices : []).map(deviceOf).filter(Boolean),
          // The home's presence as the zone applies it (HOME / AWAY): free with the reading, unlike /state.
          away: awayOf(state),
          acMode: state?.setting?.mode, fanLevel: state?.setting?.fanLevel,
          verticalSwing: state?.setting?.verticalSwing, horizontalSwing: state?.setting?.horizontalSwing,
          light: state?.setting?.light });
      }
    }
    // Fail closed on missing or inconsistent capabilities; unsupported rooms remain readable.
    for (const room of rooms) {
      room.controllable = room.online && room.controls.supported;
    }
    this.#rooms.set(`${homeId}:${generation}`, rooms);
    this.#announce(homeId, rooms);
    return rooms;
  }

  // The regular snapshot supplies topology and capabilities. A cloud range pass only needs live heating state.
  async rangeSnapshot(homeId, generation, stillNeeded) {
    const key = `${homeId}:${generation}`;
    const cached = this.#rooms.get(key);
    if (generation !== 'CLASSIC' || !cached) return this.snapshot(homeId, generation, stillNeeded);
    const home = await this.#home(homeId, generation);
    const states = await this.#request(API.classic, `${home}/zoneStates`, { stillNeeded });
    if (!states?.zoneStates || typeof states.zoneStates !== 'object') throw new ProtocolError('INVALID_RESPONSE');
    const rooms = cached.map(room => {
      if (room.type !== 'HEATING') return room;
      const state = states.zoneStates[room.id];
      const online = state?.link?.state === 'ONLINE';
      return { ...room, online, controllable: online && room.controls.supported,
        current: reading(state?.sensorDataPoints?.insideTemperature),
        target: reading(state?.setting?.temperature), power: state?.setting?.power,
        heatingPower: percent(state?.activityDataPoints?.heatingPower?.percentage),
        nextBlockAt: instant(state?.nextTimeBlock?.start ?? state?.nextScheduleChange?.start),
        away: awayOf(state), manual: !!state?.overlay, until: instant(state?.overlay?.termination?.projectedExpiry ?? state?.overlay?.termination?.expiry) };
    });
    this.#rooms.set(key, rooms);
    this.#announce(homeId, rooms);
    return rooms;
  }
  // A failure of the listener never fails the reading.
  #announce(homeId, rooms) { try { this.onRooms?.(homeId, rooms); } catch { /* the reading itself is good */ } }

  // Presence of a home whose rooms do not report it (tado° X): one request. null when tado° does not give it.
  async away(homeId) {
    const home = await this.#home(homeId);
    try {
      const state = await this.#request(API.classic, `${home}/state`);
      return state?.presence === 'AWAY' ? true : state?.presence === 'HOME' ? false : null;
    } catch (error) {
      if ([403, 404].includes(error.status)) return null;
      throw error;
    }
  }

  cachedRoom(home, generation, room) {
    return this.#rooms.get(`${home}:${generation}`)?.find(item => item.id === room);
  }

  // Names for the confirmations: the home and the room as tado° calls them, their number when they are not known.
  names(homeId, generation, roomId) {
    const room = roomId === undefined ? null : this.#rooms.get(`${homeId}:${generation}`)?.find(r => r.id === roomId);
    return { home: this.#homeNames.get(homeId) || `Maison ${homeId}`,
      room: roomId === undefined ? null : (typeof room?.name === 'string' && room.name) || `Pièce ${roomId}` };
  }

  // Last room map read from the cloud for a classic home; validated again before it is stored.
  homeTimeZone(homeId) { return this.#timeZones.get(homeId) ?? null; }

  zoneMap(homeId) {
    const zones = this.#zoneMaps.get(homeId);
    return zones ? { id: homeId, name: this.#homeNames.get(homeId) ?? '', timeZone: this.#timeZones.get(homeId) ?? null, zones } : null;
  }

  /* Copy of the heating programmes of a classic home, for the local mode. Per heating room: the active
     timetable, its blocks (all day types in one request), and the default duration of manual commands.
     A room whose copy fails is reported, not guessed; quota, session and network errors stop the copy. */
  async scheduleCopy(homeId, now = Date.now()) {
    const home = await this.#home(homeId, 'CLASSIC');
    const rooms = this.#rooms.get(`${homeId}:CLASSIC`);
    if (!rooms) throw new ProtocolError('SNAPSHOT_REQUIRED');
    const zones = {}, failed = [];
    for (const room of rooms.filter(r => r.type === 'HEATING')) {
      const zone = `${home}/zones/${id(room.id, true)}`;
      try {
        const timetable = await this.#request(API.classic, `${zone}/schedule/activeTimetable`);
        if (!Number.isInteger(timetable?.id)) throw new ProtocolError('INVALID_SCHEDULE');
        const blocks = await this.#request(API.classic, `${zone}/schedule/timetables/${timetable.id}/blocks`);
        const defaultOverlay = await this.#request(API.classic, `${zone}/defaultOverlay`);
        zones[room.id] = zoneSchedule({ timetable, blocks, defaultOverlay });
      } catch (error) {
        const local = error instanceof ProtocolError && (['INVALID_SCHEDULE', 'INVALID_RESPONSE', 'INVALID_JSON'].includes(error.code)
          || (error.code === 'HTTP_ERROR' && [400, 404, 422].includes(error.status)));
        if (!local) throw error;
        failed.push({ id: room.id, name: room.name, error: error.code });
      }
    }
    return { copiedAt: now, zones, failed };
  }

  // One dayReport request per heating room. Past days are immutable and cached in memory
  // to spare the API quota; today is always re-read.
  async history(homeId, generation, date, now = new Date()) {
    if (!['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_GENERATION');
    const home = await this.#home(homeId, generation);
    reportDate(date, now);
    const rooms = this.#rooms.get(`${homeId}:${generation}`);
    if (!rooms) throw new ProtocolError('SNAPSHOT_REQUIRED');
    const past = date !== localDate(now);
    const result = [];
    for (const room of rooms.filter(r => r.type === 'HEATING')) {
      const key = `${homeId}:${generation}:${room.id}:${date}`;
      let report = this.#reports.get(key);
      if (!report) {
        try {
          // The X generation has no observed hops equivalent; the v2 report is used for both.
          report = parseDayReport(await this.#request(API.classic,
            `${home}/zones/${id(room.id, true)}/dayReport?date=${date}`));
        } catch (error) {
          // Only a room-specific refusal or malformed report stays local to the room;
          // quota, session, network and timeout errors stop the page (no further requests).
          const local = error instanceof ProtocolError && (['INVALID_RESPONSE', 'INVALID_JSON'].includes(error.code)
            || (error.code === 'HTTP_ERROR' && [400, 404, 422].includes(error.status)));
          if (!local) throw error;
          result.push({ id: room.id, name: room.name, error: error.code, status: error.status ?? 0 });
          continue;
        }
        if (past) this.#reports.set(key, report);
      }
      result.push({ id: room.id, name: room.name, ...report });
    }
    return result;
  }

  /* Actions on the whole home, one request each: presence (away / home, a presence lock), every heating room off
     (until the next command), back on its programme, or boosted (its maximum for BOOST_SECONDS). tado° X has quick
     actions for the last three; a classic home takes one overlay request for all its rooms. Only the controllable
     heating rooms of the last reading are concerned; they are returned, with the setpoint applied, for the page. */
  async homeAction(homeId, generation, kind) {
    const home = await this.#home(homeId, generation);
    if (!HOME_ACTIONS.includes(kind)) throw new ProtocolError('INVALID_COMMAND');
    const rooms = this.#rooms.get(`${homeId}:${generation}`);
    if (!rooms) throw new ProtocolError('SNAPSHOT_REQUIRED');
    if (kind === 'away' || kind === 'home') {
      await this.#request(API.classic, `${home}/presenceLock`, { method: 'PUT', body: { homePresence: kind === 'away' ? 'AWAY' : 'HOME' } });
      return { rooms: [] };
    }
    const heating = rooms.filter(r => r.type === 'HEATING' && r.controllable);
    if (!heating.length) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const touched = heating.map(r => ({ id: r.id, celsius: kind === 'boost' ? r.scale?.max ?? null : null }));
    if (generation === 'LINE_X') {
      const quick = { off: 'allOff', resume: 'resumeSchedule', boost: 'boost' }[kind];
      await this.#request(API.lineX, `${home}/quickActions/${quick}`, { method: 'POST', body: {} });
      return { rooms: touched };
    }
    if (kind === 'resume') {
      await this.#request(API.classic, `${home}/overlay?rooms=${heating.map(r => id(r.id, true)).join(',')}`, { method: 'DELETE' });
      return { rooms: touched };
    }
    const overlays = heating.map(room => ({ room: String(id(room.id, true)), overlay: kind === 'off'
      ? { setting: climateSetting(room, { power: 'OFF' }), termination: termination('MANUAL') }
      : { setting: climateSetting(room, { power: 'ON', temperature: room.controls.scale.max }),
        termination: termination('TIMER', BOOST_SECONDS) } }));
    await this.#request(API.classic, `${home}/overlay`, { method: 'POST', body: { overlays } });
    return { rooms: touched };
  }

  /* Makes a device blink (LED or screen) so that it can be found: one request. Only a device listed in a room of the
     last reading of that home, and that tado° says can identify itself. */
  async identify(homeId, generation, serial) {
    await this.#home(homeId, generation);
    if (typeof serial !== 'string' || !/^[A-Z0-9]{6,32}$/.test(serial)) throw new ProtocolError('INVALID_DEVICE');
    const rooms = this.#rooms.get(`${homeId}:${generation}`);
    if (!rooms) throw new ProtocolError('SNAPSHOT_REQUIRED');
    const device = rooms.flatMap(r => r.devices ?? []).find(d => d.serial === serial);
    if (!device) throw new ProtocolError('DEVICE_NOT_ALLOWED');
    if (!device.identify) throw new ProtocolError('UNSUPPORTED_DEVICE_ACTION');
    await this.#request(API.classic, `/devices/${serial}/identify`, { method: 'POST' });
    return { identified: true };
  }

  /* The heating programme of a room, for the read-only viewer: its active timetable and the blocks of each day type
     (two requests, classic homes only), validated like the copy for the local mode. Kept SCHEDULE_KEEP_MS. */
  async roomSchedule(homeId, generation, roomId, now = Date.now()) {
    const home = await this.#home(homeId, generation);
    if (generation !== 'CLASSIC') throw new ProtocolError('CLASSIC_ONLY');
    id(roomId, true);
    const room = this.#rooms.get(`${homeId}:${generation}`)?.find(r => r.id === roomId);
    if (!room) throw new ProtocolError('SNAPSHOT_REQUIRED');
    if (room.type !== 'HEATING') throw new ProtocolError('INVALID_RESOURCE');
    const key = `${homeId}:${roomId}`;
    const kept = this.#schedules.get(key);
    if (kept && now - kept.readAt < SCHEDULE_KEEP_MS) return kept;
    const zone = `${home}/zones/${roomId}`;
    const timetable = await this.#request(API.classic, `${zone}/schedule/activeTimetable`);
    if (!Number.isInteger(timetable?.id)) throw new ProtocolError('INVALID_SCHEDULE');
    const blocks = await this.#request(API.classic, `${zone}/schedule/timetables/${timetable.id}/blocks`);
    const { timetable: type, blocks: list } = zoneSchedule({ timetable, blocks });
    const result = { timetable: type, blocks: list, source: 'cloud', readAt: now, timeZone: this.#timeZones.get(homeId) ?? null };
    this.#schedules.set(key, result);
    return result;
  }

  async command(homeId, generation, roomId, command, stillNeeded) {
    const home = await this.#home(homeId, generation);
    id(roomId, true);
    const room = this.cachedRoom(homeId, generation, roomId);
    if (!room?.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const base = generation === 'LINE_X' ? API.lineX : API.classic;
    const path = `${home}/${generation === 'LINE_X' ? 'rooms' : 'zones'}/${roomId}`;
    if (command?.action === 'resume') {
      return this.#request(base, path + (generation === 'LINE_X' ? '/resumeSchedule' : '/overlay'),
        generation === 'LINE_X' ? { method: 'POST', body: {}, stillNeeded } : { method: 'DELETE', stillNeeded });
    }
    if (command?.action !== 'set') throw new ProtocolError('INVALID_COMMAND');
    const setting = climateSetting(room, command);
    const body = generation === 'LINE_X' ? heatingPayload(generation, command)
      : { setting, termination: termination(command.mode, command.seconds) };
    return this.#request(base, path + (generation === 'LINE_X' ? '/manualControl' : '/overlay'),
      { method: generation === 'LINE_X' ? 'POST' : 'PUT', body, stillNeeded });
  }
}
