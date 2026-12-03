import { ProtocolError } from './transport.mjs';
import { scheduleBlocks, timetable } from './settings.mjs';

const READS = Object.freeze({ state: '/state', weather: '/weather', comfort: '/airComfort',
  users: '/users', mobileDevices: '/mobileDevices', invitations: '/invitations', heatingCircuits: '/heatingCircuits' });
const CLASSIC = new Set(['devices', 'deviceOffset', 'timetables', 'scheduleBlocks', 'earlyStart', 'defaultOverlay']);
const ZONE_READS = { earlyStart: '/earlyStart', defaultOverlay: '/defaultOverlay' };
const text = value => typeof value === 'string' ? value.slice(0, 300) : '';
const numeric = value => Number.isFinite(value) ? value : null;
function array(value) { if (!Array.isArray(value)) throw new ProtocolError('INVALID_RESPONSE'); return value; }
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProtocolError('INVALID_RESPONSE');
  return value;
}
function boolean(value) { if (typeof value !== 'boolean') throw new ProtocolError('INVALID_PARAMETER'); return value; }
function serial(value) {
  if (typeof value !== 'string' || !/^[A-Z0-9]{6,32}$/.test(value)) throw new ProtocolError('INVALID_DEVICE');
  return value;
}

// Closed list of community-documented operations; never accepts a URL or HTTP method from IPC.
export class CommunityClient {
  #devices = new Map();
  #timetables = new Map();
  #loadedDays = new Set();
  constructor(context) { this.context = context; }
  clear() { this.#devices.clear(); this.#timetables.clear(); this.#loadedDays.clear(); }

  async #home(homeId, generation, classic = false) {
    if (!['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_GENERATION');
    if (classic && generation !== 'CLASSIC') throw new ProtocolError('CLASSIC_ONLY');
    return this.context.home(homeId, generation);
  }
  #room(homeId, generation, roomId) {
    if (!Number.isSafeInteger(roomId) || roomId < 0) throw new ProtocolError('INVALID_ID');
    const room = this.context.room(homeId, generation, roomId);
    if (!room) throw new ProtocolError('SNAPSHOT_REQUIRED');
    return room;
  }
  #device(homeId, deviceId) {
    serial(deviceId);
    const device = this.#devices.get(homeId)?.find(d => d.serialNo === deviceId);
    if (!device) throw new ProtocolError('DEVICE_NOT_ALLOWED');
    return device;
  }
  #day(homeId, roomId, typeId, dayType) {
    timetable(typeId, dayType);
    if (!this.#timetables.get(`${homeId}:${roomId}`)?.includes(typeId)) throw new ProtocolError('TIMETABLE_NOT_LOADED');
    return `${homeId}:${roomId}:${typeId}:${dayType}`;
  }

  async read(homeId, generation, resource, params = {}) {
    if (!params || typeof params !== 'object' || Array.isArray(params)
      || !(Object.hasOwn(READS, resource) || CLASSIC.has(resource))) throw new ProtocolError('INVALID_RESOURCE');
    const home = await this.#home(homeId, generation, CLASSIC.has(resource));
    if (Object.hasOwn(READS, resource)) {
      const raw = await this.context.request(home + READS[resource]);
      return this.#summarize(resource, raw);
    }
    if (resource === 'devices') {
      const raw = array(await this.context.request(home + '/devices'));
      const devices = raw.filter(d => typeof d?.serialNo === 'string' && /^[A-Z0-9]{6,32}$/.test(d.serialNo))
        .map(d => ({ serialNo: d.serialNo, deviceType: text(d.deviceType), firmware: text(String(d.currentFwVersion ?? '')),
          battery: text(d.batteryState), connected: typeof d.connectionState?.value === 'boolean' ? d.connectionState.value : null,
          childLockEnabled: typeof d.childLockEnabled === 'boolean' ? d.childLockEnabled : null,
          capabilities: (Array.isArray(d.characteristics?.capabilities) ? d.characteristics.capabilities : []).filter(v =>
            ['IDENTIFY', 'INSIDE_TEMPERATURE_MEASUREMENT'].includes(v)) }));
      this.#devices.set(homeId, devices);
      return devices;
    }
    if (resource === 'deviceOffset') {
      const device = this.#device(homeId, params.deviceId);
      if (!device.capabilities.includes('INSIDE_TEMPERATURE_MEASUREMENT')) throw new ProtocolError('UNSUPPORTED_DEVICE_ACTION');
      const raw = object(await this.context.request(`/devices/${device.serialNo}/temperatureOffset`));
      return { celsius: numeric(raw.celsius) };
    }
    const room = this.#room(homeId, generation, params.roomId);
    const zone = `${home}/zones/${room.id}`;
    if (Object.hasOwn(ZONE_READS, resource)) {
      const raw = object(await this.context.request(zone + ZONE_READS[resource]));
      return resource === 'earlyStart' ? { enabled: raw.enabled === true }
        : { terminationCondition: { type: text(raw.terminationCondition?.type),
          durationInSeconds: numeric(raw.terminationCondition?.durationInSeconds) } };
    }
    if (resource === 'timetables') {
      const active = object(await this.context.request(zone + '/schedule/activeTimetable'));
      const types = array(await this.context.request(zone + '/schedule/timetables'))
        .filter(t => t && [0, 1, 2].includes(t.id)).map(t => ({ id: t.id, type: text(t.type) }));
      this.#timetables.set(`${homeId}:${room.id}`, types.map(t => t.id));
      return { active: { id: active.id, type: text(active.type) }, types };
    }
    if (resource === 'scheduleBlocks') {
      const key = this.#day(homeId, room.id, params.timetableId, params.dayType);
      const raw = array(await this.context.request(`${zone}/schedule/timetables/${params.timetableId}/blocks/${params.dayType}`));
      this.#loadedDays.add(key);
      return raw.map(block => ({ dayType: text(block?.dayType), start: text(block?.start), end: text(block?.end),
        geolocationOverride: block?.geolocationOverride,
        setting: { type: text(block?.setting?.type), power: text(block?.setting?.power),
          temperature: numeric(block?.setting?.temperature?.celsius), acMode: text(block?.setting?.mode),
          fanLevel: text(block?.setting?.fanLevel), verticalSwing: text(block?.setting?.verticalSwing),
          horizontalSwing: text(block?.setting?.horizontalSwing), light: text(block?.setting?.light) } }));
    }
    throw new ProtocolError('INVALID_RESOURCE');
  }

  #summarize(resource, raw) {
    if (resource === 'users') return array(raw).map(u => ({ name: text(u?.name), email: text(u?.email), username: text(u?.username) }));
    if (resource === 'mobileDevices') return array(raw).map(d => ({ name: text(d?.name), deviceType: text(d?.deviceType),
      geoTrackingEnabled: d?.settings?.geoTrackingEnabled === true, atHome: d?.location?.atHome === true }));
    if (resource === 'invitations') return array(raw).map(i => ({ email: text(i?.email), firstSent: text(i?.firstSent) }));
    if (resource === 'heatingCircuits') return array(raw).map(c => ({ id: c?.id, name: text(c?.name) }));
    object(raw);
    if (resource === 'state') return { presence: text(raw.presence), presenceLocked: raw.presenceLocked === true };
    if (resource === 'weather') return { temperature: numeric(raw.outsideTemperature?.celsius),
      condition: text(raw.weatherState?.value), solarIntensity: numeric(raw.solarIntensity?.percentage) };
    if (resource === 'comfort') return { freshness: text(raw.freshness?.value),
      comfort: array(raw.comfort ?? []).map(c => ({ roomId: c?.roomId, temperatureLevel: text(c?.temperatureLevel), humidityLevel: text(c?.humidityLevel) })) };
    throw new ProtocolError('INVALID_RESOURCE');
  }

  async prepare(homeId, generation, resource, params = {}) {
    const input = structuredClone(params);
    const plan = await this.#plan(homeId, generation, resource, input);
    return { label: plan.label, apply: async () => {
      // A confirmation can outlive a session or a reload. Validate membership again before writing.
      const checked = await this.#plan(homeId, generation, resource, input);
      return this.context.request(checked.path, { method: checked.method, ...(checked.body !== undefined ? { body: checked.body } : {}) });
    } };
  }

  async #plan(homeId, generation, resource, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || !['presence', 'deviceChildLock', 'deviceIdentify', 'deviceOffset', 'scheduleActive', 'scheduleBlocks', 'earlyStart', 'defaultOverlay'].includes(resource)) {
      throw new ProtocolError('INVALID_RESOURCE');
    }
    const home = await this.#home(homeId, generation, resource !== 'presence');
    if (resource === 'presence') {
      if (!['HOME', 'AWAY', 'AUTO'].includes(input.presence)) throw new ProtocolError('INVALID_PARAMETER');
      return { path: home + '/presenceLock', method: input.presence === 'AUTO' ? 'DELETE' : 'PUT',
        ...(input.presence !== 'AUTO' ? { body: { homePresence: input.presence } } : {}),
        label: input.presence === 'AUTO' ? 'Rendre la présence automatique ?'
          : input.presence === 'HOME' ? 'Déclarer la maison occupée ?' : 'Déclarer la maison absente ?' };
    }
    if (['deviceChildLock', 'deviceIdentify', 'deviceOffset'].includes(resource)) {
      const device = this.#device(homeId, input.deviceId);
      const path = `/devices/${device.serialNo}`;
      if (resource === 'deviceIdentify') {
        if (!device.capabilities.includes('IDENTIFY')) throw new ProtocolError('UNSUPPORTED_DEVICE_ACTION');
        return { path: path + '/identify', method: 'POST', label: `Identifier l’appareil ${device.serialNo} sur son écran ?` };
      }
      if (resource === 'deviceChildLock') {
        if (typeof device.childLockEnabled !== 'boolean') throw new ProtocolError('UNSUPPORTED_DEVICE_ACTION');
        return { path: path + '/childLock', method: 'PUT', body: { childLockEnabled: boolean(input.enabled) },
          label: `${input.enabled ? 'Activer' : 'Désactiver'} le verrouillage enfant de ${device.serialNo} ?` };
      }
      if (!device.capabilities.includes('INSIDE_TEMPERATURE_MEASUREMENT')) throw new ProtocolError('UNSUPPORTED_DEVICE_ACTION');
      if (!Number.isFinite(input.celsius) || Math.abs(input.celsius) > 10) throw new ProtocolError('INVALID_OFFSET');
      return { path: path + '/temperatureOffset', method: 'PUT', body: { celsius: input.celsius },
        label: `Corriger la mesure de ${device.serialNo} de ${input.celsius} °C ?` };
    }
    const room = this.#room(homeId, generation, input.roomId);
    if (!room.controllable) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const zone = `${home}/zones/${room.id}`;
    if (resource === 'scheduleActive') {
      timetable(input.timetableId);
      if (!this.#timetables.get(`${homeId}:${room.id}`)?.includes(input.timetableId)) throw new ProtocolError('TIMETABLE_NOT_LOADED');
      return { path: zone + '/schedule/activeTimetable', method: 'PUT', body: { id: input.timetableId },
        label: `Changer le programme actif de ${room.name} ?` };
    }
    if (resource === 'scheduleBlocks') {
      const key = this.#day(homeId, room.id, input.timetableId, input.dayType);
      if (!this.#loadedDays.has(key)) throw new ProtocolError('SCHEDULE_NOT_LOADED');
      return { path: `${zone}/schedule/timetables/${input.timetableId}/blocks/${input.dayType}`, method: 'PUT',
        body: scheduleBlocks(room, input.dayType, input.blocks),
        label: `Remplacer TOUS les créneaux de ${room.name}, ${input.dayType}, programme ${input.timetableId} ?` };
    }
    if (resource === 'earlyStart') {
      if (room.type !== 'HEATING') throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
      return { path: zone + '/earlyStart', method: 'PUT', body: { enabled: boolean(input.enabled) }, label: `Modifier le démarrage anticipé de ${room.name} ?` };
    }
    if (resource === 'defaultOverlay') {
      if (!['MANUAL', 'TADO_MODE', 'TIMER'].includes(input.mode)) throw new ProtocolError('INVALID_TERMINATION');
      const condition = { type: input.mode };
      if (input.mode === 'TIMER') {
        if (!Number.isInteger(input.seconds) || input.seconds < 60 || input.seconds > 86400) throw new ProtocolError('INVALID_DURATION');
        condition.durationInSeconds = input.seconds;
      }
      return { path: zone + '/defaultOverlay', method: 'PUT', body: { terminationCondition: condition },
        label: `Modifier la durée des commandes faites sur le thermostat de ${room.name} ?` };
    }
    throw new ProtocolError('INVALID_RESOURCE');
  }
}
