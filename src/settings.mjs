import { ProtocolError } from './transport.mjs';

export const AC_MODES = ['AUTO', 'COOL', 'HEAT', 'DRY', 'FAN'];
const OPTIONS = {
  fanLevel: ['AUTO', 'LEVEL1', 'LEVEL2', 'LEVEL3', 'LEVEL4', 'LEVEL5', 'SILENT'],
  verticalSwing: ['OFF', 'MID_UP', 'MID_DOWN', 'ON', 'DOWN', 'UP', 'MID'],
  horizontalSwing: ['OFF', 'ON', 'RIGHT', 'LEFT', 'MID_RIGHT', 'MID_LEFT'],
  light: ['OFF', 'ON'],
};
export const DAY_TYPES = Object.freeze({
  0: ['MONDAY_TO_SUNDAY'],
  1: ['MONDAY_TO_FRIDAY', 'SATURDAY', 'SUNDAY'],
  2: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'],
});

export function scale(value) {
  return value && Number.isFinite(value.min) && Number.isFinite(value.max)
    && Number.isFinite(value.step) && value.min < value.max && value.step > 0
    ? { min: value.min, max: value.max, step: value.step } : null;
}

// Only documented enum values are exposed; unknown device modes fail closed.
export function controls(type, caps) {
  const result = { supported: false, scale: null, modes: {} };
  if (!caps || caps.type !== type) return result;
  if (type === 'HEATING' || (type === 'HOT_WATER' && caps.canSetTemperature === true)) {
    result.scale = scale(caps.temperatures?.celsius);
    result.supported = !!result.scale;
  } else if (type === 'HOT_WATER' && caps.canSetTemperature === false) result.supported = true;
  else if (type === 'AIR_CONDITIONING') {
    for (const mode of AC_MODES) {
      if (!caps[mode] || typeof caps[mode] !== 'object') continue;
      const config = { scale: scale(caps[mode].temperatures?.celsius) };
      if (caps[mode].temperatures && !config.scale) continue;
      for (const [key, values] of Object.entries(OPTIONS)) {
        config[key] = Array.isArray(caps[mode][key]) ? caps[mode][key].filter(v => values.includes(v)) : [];
      }
      result.modes[mode] = config;
    }
    result.supported = Object.keys(result.modes).length > 0;
  }
  return result;
}

export function temperature(value, bounds) {
  if (!bounds || !Number.isFinite(value) || value < bounds.min || value > bounds.max
    || Math.abs((value - bounds.min) / bounds.step - Math.round((value - bounds.min) / bounds.step)) > 1e-6) {
    throw new ProtocolError('INVALID_TEMPERATURE');
  }
  return { celsius: value };
}

export function climateSetting(room, input) {
  if (!input || !['ON', 'OFF'].includes(input.power)) throw new ProtocolError('INVALID_POWER');
  if (!room.controls?.supported) throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
  const setting = { type: room.type, power: input.power };
  if (input.power === 'OFF') return setting;
  if (room.type === 'AIR_CONDITIONING') {
    const mode = room.controls.modes[input.acMode];
    if (!mode) throw new ProtocolError('INVALID_AC_MODE');
    setting.mode = input.acMode;
    if (mode.scale) setting.temperature = temperature(input.temperature, mode.scale);
    else if (input.temperature != null) throw new ProtocolError('INVALID_TEMPERATURE');
    for (const key of Object.keys(OPTIONS)) {
      if (input[key] === undefined || input[key] === '') continue;
      if (!mode[key].includes(input[key])) throw new ProtocolError('INVALID_AC_OPTION');
      setting[key] = input[key];
    }
  } else if (room.controls.scale) setting.temperature = temperature(input.temperature, room.controls.scale);
  else if (input.temperature != null) throw new ProtocolError('INVALID_TEMPERATURE');
  return setting;
}

export function timetable(value, day) {
  if (!Number.isInteger(value) || !Object.hasOwn(DAY_TYPES, value)
    || (day !== undefined && !DAY_TYPES[value].includes(day))) throw new ProtocolError('INVALID_TIMETABLE');
  return value;
}

function minute(time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new ProtocolError('INVALID_SCHEDULE');
  }
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

// PUT replaces the entire day: require explicit, contiguous, ordered 24-hour coverage.
export function scheduleBlocks(room, dayType, blocks) {
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 48) throw new ProtocolError('INVALID_SCHEDULE');
  let previous = 0;
  const output = blocks.map((block, index) => {
    if (!block || block.dayType !== dayType || typeof block.geolocationOverride !== 'boolean') {
      throw new ProtocolError('INVALID_SCHEDULE');
    }
    const start = minute(block.start);
    const end = block.end === '00:00' && index === blocks.length - 1 ? 1440 : minute(block.end);
    if (start !== previous || end <= start) throw new ProtocolError('INVALID_SCHEDULE');
    previous = end;
    return { dayType, start: block.start, end: block.end, geolocationOverride: block.geolocationOverride,
      setting: climateSetting(room, block.setting) };
  });
  if (previous !== 1440) throw new ProtocolError('INVALID_SCHEDULE');
  return output;
}
