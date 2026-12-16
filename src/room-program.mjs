import { ProtocolError } from './transport.mjs';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 1440, WEEK = 7 * DAY, MINUTE = 60000;
const formats = new Map();
const weekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const position = (date, zone) => {
  if (!formats.has(zone)) {
    if (formats.size >= 16) formats.delete(formats.keys().next().value);
    formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  const clock = Object.fromEntries(formats.get(zone).formatToParts(date).map(({ type, value }) => [type, value]));
  return { minute: weekday[clock.weekday] * DAY + Number(clock.hour) * 60 + Number(clock.minute),
    midnight: Date.UTC(Number(clock.year), Number(clock.month) - 1, Number(clock.day)) };
};

export function roomProgram(raw) {
  const reject = () => { throw new ProtocolError('INVALID_ROOM_PROGRAM'); };
  const timeZone = raw?.timeZone;
  if (typeof timeZone !== 'string' || !timeZone) reject();
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { reject(); }
  if (!Array.isArray(raw.slots) || raw.slots.length < 1 || raw.slots.length > 48) reject();
  const segments = [];
  const slots = raw.slots.map(input => {
    const { days, start, end, celsius, delta } = input ?? {};
    if (!Array.isArray(days) || !days.length || days.length > 7 || new Set(days).size !== days.length
        || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)
        || typeof start !== 'string' || typeof end !== 'string' || !TIME.test(start) || !TIME.test(end)
        || (start === end && start !== '00:00') || !Number.isFinite(celsius) || celsius < 5 || celsius > 30
        || (delta !== null && (!Number.isFinite(delta) || delta < 0.1 || delta > 5
          || Math.abs(delta * 10 - Math.round(delta * 10)) > 1e-6
          || celsius - delta < 5 - 1e-8 || celsius + delta > 30 + 1e-8))) reject();
    // From midnight to midnight: the whole day.
    const from = minutes(start), to = minutes(end);
    for (const day of days) {
      const first = day * DAY + from, last = day * DAY + to + (to <= from ? DAY : 0);
      segments.push([first, Math.min(last, WEEK)]);
      if (last > WEEK) segments.push([0, last - WEEK]);
    }
    return { days: [...days].sort(), start, end, celsius, delta };
  });
  segments.sort(([a], [b]) => a - b);
  if (segments.some(([start], i) => i > 0 && start < segments[i - 1][1])) reject();
  return { timeZone, slots };
}

function slotAt({ slots, timeZone }, now) {
  const { minute, midnight } = position(new Date(now), timeZone);
  for (const [index, slot] of slots.entries()) {
    const from = minutes(slot.start), to = minutes(slot.end);
    const duration = to - from + (to <= from ? DAY : 0);
    for (const day of slot.days) {
      const elapsed = (minute - (day * DAY + from) + WEEK) % WEEK;
      const started = midnight - (elapsed > minute % DAY ? DAY * MINUTE : 0);
      if (elapsed < duration) return { ...slot, key: index + ':' + started };
    }
  }
  return null;
}

export function activeRoomSlot(program, now) { return program ? slotAt(program, now) : null; }

// When the schedule next changes: a slot starts or ends.
export function nextSlotChange(program, now) {
  const { minute } = position(new Date(now), program.timeZone);
  const ahead = Math.min(...program.slots.flatMap(({ days, start, end }) => {
    const from = minutes(start), to = minutes(end);
    return days.flatMap(day => [day * DAY + from, day * DAY + to + (to <= from ? DAY : 0)]);
  }).map(edge => (edge - minute + WEEK) % WEEK || WEEK));
  const at = Math.floor(now / MINUTE) * MINUTE + ahead * MINUTE;
  // The clocks may change in between: come back to the wall-clock time of the slot.
  const shift = (position(new Date(at), program.timeZone).minute - minute - ahead + 2 * WEEK + WEEK / 2) % WEEK - WEEK / 2;
  return at - shift * MINUTE > now ? at - shift * MINUTE : at;
}

// Walk actual minutes, not wall-clock minutes: an offset change must not let a lease spill over a boundary.
export function slotLeaseSeconds(program, now, key, maxSeconds) {
  const end = now + maxSeconds * 1000;
  let next = Math.floor(now / MINUTE) * MINUTE + MINUTE;
  for (; next < end; next += MINUTE) if (slotAt(program, next)?.key !== key) break;
  return Math.floor((Math.min(next, end) - now) / 1000);
}
