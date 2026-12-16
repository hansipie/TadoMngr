import { ProtocolError } from './transport.mjs';
import { DAY_TYPES } from './settings.mjs';

/* Local copy of the tado° heating programmes, used when the bridge is driven over HomeKit.
   Shapes come from the community-documented schedule endpoints (activeTimetable, timetables/{id}/blocks,
   defaultOverlay); they are validated here and reduced to what the local mode needs. */

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const ALL_DAYS = new Set(Object.values(DAY_TYPES).flat());
const TERMINATIONS = ['MANUAL', 'TADO_MODE', 'TIMER', 'NEXT_TIME_BLOCK'];

// One heating block: day type, start, end ('00:00' as end means midnight), power and setpoint.
function block(raw) {
  if (!raw || !ALL_DAYS.has(raw.dayType) || !TIME.test(raw.start ?? '') || !TIME.test(raw.end ?? '')) return null;
  const end = raw.end === '00:00' ? 1440 : minutes(raw.end);
  if (end <= minutes(raw.start)) return null;
  const power = raw.setting?.power;
  if (power === 'OFF') return { dayType: raw.dayType, start: raw.start, end: raw.end, power: 'OFF', celsius: null };
  const celsius = raw.setting?.temperature?.celsius;
  if (power !== 'ON' || !Number.isFinite(celsius) || celsius < 5 || celsius > 30) return null;
  return { dayType: raw.dayType, start: raw.start, end: raw.end, power: 'ON', celsius };
}

/* A zone's programme: the active timetable and its blocks. Blocks of other day types are dropped, and
   each day type must cover the whole day without gap or overlap, otherwise the copy is refused. */
export function zoneSchedule({ timetable, blocks, defaultOverlay = null }) {
  const id = timetable?.id;
  if (!Object.hasOwn(DAY_TYPES, id) || !Array.isArray(blocks)) throw new ProtocolError('INVALID_SCHEDULE');
  const days = DAY_TYPES[id];
  const parsed = blocks.map(block);
  if (parsed.some(b => b === null)) throw new ProtocolError('INVALID_SCHEDULE');
  const kept = parsed.filter(b => days.includes(b.dayType));
  for (const day of days) {
    const list = kept.filter(b => b.dayType === day).sort((a, b) => minutes(a.start) - minutes(b.start));
    let previous = 0;
    for (const b of list) {
      if (minutes(b.start) !== previous) throw new ProtocolError('INVALID_SCHEDULE');
      previous = b.end === '00:00' ? 1440 : minutes(b.end);
    }
    if (previous !== 1440) throw new ProtocolError('INVALID_SCHEDULE');
  }
  const type = defaultOverlay?.terminationCondition?.type;
  const seconds = defaultOverlay?.terminationCondition?.durationInSeconds;
  return { timetable: id, blocks: kept.slice(0, 7 * 48),
    defaultOverlay: TERMINATIONS.includes(type) ? { type, seconds: Number.isInteger(seconds) && seconds > 0 ? seconds : null } : null };
}

// Re-validates a stored copy (it comes back from disk); invalid zones are dropped, never guessed.
export function validSchedules(value) {
  if (!value || typeof value !== 'object' || !Number.isFinite(value.copiedAt) || !value.zones || typeof value.zones !== 'object') return null;
  const zones = {};
  for (const [key, zone] of Object.entries(value.zones).slice(0, 100)) {
    if (!/^\d{1,9}$/.test(key)) continue;
    try {
      zones[key] = zoneSchedule({ timetable: { id: zone?.timetable }, blocks: (zone?.blocks ?? []).map(b => ({
        dayType: b?.dayType, start: b?.start, end: b?.end,
        setting: { power: b?.power, temperature: { celsius: b?.celsius } } })),
      defaultOverlay: zone?.defaultOverlay ? { terminationCondition: { type: zone.defaultOverlay.type,
        durationInSeconds: zone.defaultOverlay.seconds ?? undefined } } : null });
    } catch { /* drop this zone */ }
  }
  return { copiedAt: value.copiedAt, zones };
}

const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const ENGLISH = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Weekday and minute of the day in the home's time zone (falls back to the computer's zone).
export function homeClock(date, timeZone) {
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timeZone || undefined,
      weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(p => [p.type, p.value]));
  } catch {
    return homeClock(date, undefined);
  }
  return { weekday: ENGLISH[parts.weekday], minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

// When a block in force ends (timestamp).
export function blockEnd({ end }, date, timeZone) {
  const left = (end === '00:00' ? 1440 : minutes(end)) - homeClock(date, timeZone).minute;
  return Math.floor(Number(date) / 60000) * 60000 + left * 60000;
}

// The block in force now for a zone's copied programme, or null when the copy does not cover it.
export function currentBlock(schedule, date, timeZone) {
  if (!schedule) return null;
  const { weekday, minute } = homeClock(date, timeZone);
  const name = WEEKDAYS[weekday];
  const dayType = schedule.timetable === 0 ? 'MONDAY_TO_SUNDAY'
    : schedule.timetable === 2 ? name
      : name === 'SATURDAY' || name === 'SUNDAY' ? name : 'MONDAY_TO_FRIDAY';
  return schedule.blocks.find(b => b.dayType === dayType && minutes(b.start) <= minute
    && minute < (b.end === '00:00' ? 1440 : minutes(b.end))) ?? null;
}
