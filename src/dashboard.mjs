/* Dashboard: a summary of the home, built from what Tado° Manager already holds. That is the last reading of the
   rooms (cloud or local), with the bridge's real-time values on top when a bridge is paired. Building it never sends a
   request; only the gaps of the curves are filled from tado°'s day reports, read sparingly (electron/main.mjs).
   Its texts are in the interface language (src/i18n.mjs), French unless told otherwise. */
import { localeOf, translator } from './i18n.mjs';

export const DASHBOARD_FLAG = '--dashboard';
// After a command, the bridge may still push the old power and setpoint for a few minutes (see the page's settling).
export const SETTLE_MS = 5 * 60000;

const finite = value => (Number.isFinite(value) ? value : null);

/* reading: { homeId, generation, name, mode, at, rooms } or null. live: { source, updatedAt, rooms } or null.
   settle: Map of "homeId:roomId" to the time until which the bridge's power and setpoint are ignored.
   language: the interface language, passed on to the dashboard's page. */
export function summary({ reading, live = null, mode = null, outage = false, status = '', quota = null,
  settle = new Map(), curveMap = new Map(), span = null, now = Date.now(), language = 'fr' }) {
  const t = translator(language);
  const base = { ready: !!reading, mode, outage, status, language, quota: quotaLine(mode === 'cloud' ? quota : null, now, language) };
  if (!reading) return { ...base, home: null, readAt: null, live: null, presence: null, rooms: [], alerts: base.quota?.alert ? [base.quota.text] : [] };
  const patches = new Map((live?.source ? live.rooms : []).map(p => [p.id, p]));
  const rooms = reading.rooms.map(room => {
    const shown = {
      id: room.id, name: room.name || t('room.name', { id: room.id }), type: room.type, local: !!room.local,
      online: room.online !== false, current: finite(room.current), humidity: finite(room.humidity),
      target: finite(room.target), power: room.power ?? null, lowBattery: room.lowBattery ?? null,
      heating: room.heating ?? (Number.isFinite(room.heatingPower) ? room.heatingPower > 0 : null),
      manual: room.manual ?? null, curve: curveMap.get(room.id) ?? null,
    };
    const patch = patches.get(room.id);
    // An offline reading from the bridge never hides the last cloud values (same rule as the main window).
    if (!patch || (!patch.online && !room.local)) return shown;
    const lagging = !room.local && (settle.get(`${reading.homeId}:${room.id}`) ?? 0) > now;
    for (const key of ['online', 'current', 'humidity', 'target', 'power', 'heating', 'lowBattery']) {
      if (!(key in patch)) continue;
      if (lagging && ['power', 'target', 'heating'].includes(key)) continue;
      // In cloud mode, a value the bridge does not have (null) never hides the cloud's.
      if (room.local || patch[key] !== null) shown[key] = patch[key];
    }
    return shown;
  });
  const away = reading.rooms.map(r => r.away).filter(a => a === true || a === false);
  const alerts = [];
  const names = list => list.map(r => r.name).join(', ');
  const offline = rooms.filter(r => !r.online);
  if (offline.length) alerts.push(t('dashboard.offline', { names: names(offline) }));
  const battery = rooms.filter(r => r.lowBattery === true);
  if (battery.length) alerts.push(t('dashboard.battery', { names: names(battery) }));
  if (base.quota?.alert) alerts.push(base.quota.text);
  return { ...base, home: reading.name || t('home.name', { id: reading.homeId }), readAt: reading.at, span,
    live: live?.source ? { source: live.source, updatedAt: live.updatedAt ?? null } : null,
    presence: away.length ? (away.includes(true) ? 'away' : 'home') : null, rooms, alerts };
}

/* Curves of the last hours, per room: measured temperature, setpoint and heating, cut to [from, to].
   local: the day reports of the history Tado° Manager records from the bridge (one per day the window covers,
   oldest first). cloud: tado°'s day reports of the same days, when they were read (see gaps).
   The recorded history comes first; the cloud reports only fill the times the bridge did not record.
   source: 'bridge', 'cloud', or 'mixed' when the cloud filled gaps in the recorded history.
   ranges: the thresholds recorded by the pilots ({ roomId: [{ from, to, min, max }] } per day), cut the same way. */
export const CURVE_HOURS = 12;
export function curves({ rooms, local = [], cloud = [], ranges = [], from, to }) {
  const result = new Map();
  for (const room of rooms) {
    const days = local.map(day => day?.find(r => r.id === room.id)).filter(Boolean);
    const own = cut(days, from, to);
    const reports = cloud.map(day => day?.find(r => r.id === room.id && !r.error)).filter(Boolean);
    let curve = { ...own, source: own.temperature.length || own.heat.length ? 'bridge' : null };
    if (reports.length) {
      const report = cut(reports, from, to), held = coverage(days);
      const holes = key => free(held[key], from, to);
      const fill = { temperature: report.temperature.filter(([t]) => holes('temperature').some(h => t >= h.from && t < h.to)),
        target: clip(report.target, holes('target')), heat: clip(report.heat, holes('heat')) };
      if (fill.temperature.length || fill.target.length || fill.heat.length) {
        const by = (a, b) => a.from - b.from;
        curve = { temperature: [...own.temperature, ...fill.temperature].sort((a, b) => a[0] - b[0]),
          target: [...own.target, ...fill.target].sort(by), heat: [...own.heat, ...fill.heat].sort(by),
          source: curve.source ? 'mixed' : 'cloud' };
      }
    }
    const held = ranges.flatMap(day => (Array.isArray(day?.[room.id]) ? day[room.id] : []))
      .filter(i => i.to > from && i.from < to && Number.isFinite(i.min) && Number.isFinite(i.max))
      .map(i => ({ from: Math.max(i.from, from), to: Math.min(i.to, to), min: i.min, max: i.max }))
      .sort((a, b) => a.from - b.from);
    if (held.length) curve.ranges = held;
    if (curve.temperature.length || curve.heat.length) result.set(room.id, curve);
  }
  return result;
}

/* The times of [from, to] without any recorded temperature, in any room (rooms: the rooms tado° has a report for),
   merged, shorter than `min` left out: what a cloud report can fill. A recorded value stands for 15 minutes. */
export const MIN_GAP_MS = 10 * 60000;
export function gaps({ rooms, local = [], from, to, min = MIN_GAP_MS }) {
  const holes = rooms.flatMap(room => free(coverage(local.map(day => day?.find(r => r.id === room.id)).filter(Boolean))
    .temperature, from, to));
  return union(holes).filter(h => h.to - h.from >= min);
}

// What the recorded history holds, per kind: a temperature stands for HOLD_MS, an interval for itself.
const HOLD_MS = 15 * 60000;
function coverage(days) {
  const temperature = union(days.flatMap(r => (Array.isArray(r.temperature) ? r.temperature : []))
    .filter(([, v]) => Number.isFinite(v)).map(([t]) => ({ from: t, to: t + HOLD_MS })));
  const own = key => days.flatMap(r => (Array.isArray(r[key]) ? r[key] : [])).filter(i => i.value !== undefined);
  return { temperature, target: union([...temperature, ...own('target')]), heat: union([...temperature, ...own('heat')]) };
}
function union(spans) {
  const merged = [];
  for (const { from, to } of [...spans].filter(s => s.to > s.from).sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to); else merged.push({ from, to });
  }
  return merged;
}
// The parts of [from, to] outside the (merged) spans.
function free(spans, from, to) {
  const holes = [];
  let start = from;
  for (const s of spans) {
    if (s.to <= start) continue;
    if (s.from >= to) break;
    if (s.from > start) holes.push({ from: start, to: s.from });
    start = Math.max(start, s.to);
  }
  if (start < to) holes.push({ from: start, to });
  return holes;
}
function clip(intervals, holes) {
  return intervals.flatMap(i => holes.filter(h => h.to > i.from && h.from < i.to)
    .map(h => ({ from: Math.max(i.from, h.from), to: Math.min(i.to, h.to), value: i.value })));
}
/* The time axis of the charts: it starts with the first recorded value when the recording is more recent than the
   window (just after the recording started, 12 empty hours would squeeze the curves into a few pixels), with at least
   MIN_SPAN_MS shown. The same axis for every room, so the charts line up. partial: nothing was recorded before
   `since`, the time of the first value. */
export const MIN_SPAN_MS = 3600000;
export function curveSpan(curveMap, { from, to }, min = MIN_SPAN_MS) {
  const starts = [...curveMap.values()].map(c => Math.min(c.temperature[0]?.[0] ?? Infinity, c.heat[0]?.from ?? Infinity))
    .filter(Number.isFinite);
  // A recording that starts within 15 minutes of the window covers it: the samples are 5 minutes apart at most.
  if (!starts.length || Math.min(...starts) <= from + 15 * 60000) return { from, to, partial: false };
  const since = Math.min(...starts);
  return { from: Math.max(from, Math.min(since, to - min)), to, partial: true, since };
}
function cut(reports, from, to) {
  const intervals = key => reports.flatMap(r => (Array.isArray(r[key]) ? r[key] : []))
    .filter(i => i.to > from && i.from < to && i.value !== undefined)
    .map(i => ({ from: Math.max(i.from, from), to: Math.min(i.to, to), value: i.value }));
  return {
    temperature: reports.flatMap(r => (Array.isArray(r.temperature) ? r.temperature : []))
      .filter(([t, v]) => t >= from && t <= to && Number.isFinite(v)).sort((a, b) => a[0] - b[0]),
    target: intervals('target'),
    heat: intervals('heat').filter(i => i.value > 0),
  };
}

const clock = (ms, language) => new Date(ms).toLocaleTimeString(localeOf(language), { hour: '2-digit', minute: '2-digit' });

// The quota in one line, with whether it deserves an alert (exhausted, or down to the reserve kept for commands).
export function quotaLine(q, now = Date.now(), language = 'fr') {
  if (!q) return null;
  const t = translator(language);
  if (q.blockedUntil && q.blockedUntil > now) {
    return { text: t('dashboard.quotaOut', { time: clock(q.blockedUntil, language) }), level: 'out', alert: true };
  }
  if (q.remaining === null || q.remaining === undefined) return { text: t('dashboard.quotaUnknown'), level: 'ok', alert: false };
  const low = q.remaining <= q.reserve;
  return { text: t('dashboard.quota', { n: q.remaining, estimated: q.estimated }), level: low ? 'low' : 'ok', alert: low };
}
