/* Dashboard: a summary of the home, built only from what Tado° Manager already holds. That is the last reading of the
   rooms (cloud or local), with the bridge's real-time values on top when a bridge is paired. Building it never sends a
   request, so it never uses tado° quota. */

export const DASHBOARD_FLAG = '--dashboard';
// After a command, the bridge may still push the old power and setpoint for a few minutes (see the page's settling).
export const SETTLE_MS = 5 * 60000;

const finite = value => (Number.isFinite(value) ? value : null);

/* reading: { homeId, generation, name, mode, at, rooms } or null. live: { source, updatedAt, rooms } or null.
   settle: Map of "homeId:roomId" to the time until which the bridge's power and setpoint are ignored. */
export function summary({ reading, live = null, mode = null, outage = false, status = '', quota = null,
  settle = new Map(), curveMap = new Map(), span = null, now = Date.now() }) {
  const base = { ready: !!reading, mode, outage, status, quota: quotaLine(mode === 'cloud' ? quota : null, now) };
  if (!reading) return { ...base, home: null, readAt: null, live: null, presence: null, rooms: [], alerts: base.quota?.alert ? [base.quota.text] : [] };
  const patches = new Map((live?.source ? live.rooms : []).map(p => [p.id, p]));
  const rooms = reading.rooms.map(room => {
    const shown = {
      id: room.id, name: room.name || `Pièce ${room.id}`, type: room.type, local: !!room.local,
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
  if (offline.length) alerts.push(`Hors ligne : ${names(offline)}`);
  const battery = rooms.filter(r => r.lowBattery === true);
  if (battery.length) alerts.push(`Pile faible : ${names(battery)}`);
  if (base.quota?.alert) alerts.push(base.quota.text);
  return { ...base, home: reading.name || `Maison ${reading.homeId}`, readAt: reading.at, span,
    live: live?.source ? { source: live.source, updatedAt: live.updatedAt ?? null } : null,
    presence: away.length ? (away.includes(true) ? 'away' : 'home') : null, rooms, alerts };
}

/* Curves of the last hours, per room: measured temperature, setpoint and heating, cut to [from, to].
   local: the day reports of the history Tado° Manager records from the bridge (one per day the window covers,
   oldest first). cloud: today's tado° report, when the main window has already loaded it (no request here).
   The recorded history comes first; the cloud report only fills a room without any recorded temperature. */
export const CURVE_HOURS = 12;
export function curves({ rooms, local = [], cloud = [], from, to }) {
  const result = new Map();
  for (const room of rooms) {
    const own = cut(local.map(day => day?.find(r => r.id === room.id)).filter(Boolean), from, to);
    const report = cloud.find(r => r.id === room.id && !r.error);
    const curve = own.temperature.length ? { ...own, source: 'bridge' }
      : report ? { ...cut([report], from, to), source: 'cloud' } : null;
    if (curve && (curve.temperature.length || curve.heat.length)) result.set(room.id, curve);
  }
  return result;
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

const clock = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// The quota in one line, with whether it deserves an alert (exhausted, or down to the reserve kept for commands).
export function quotaLine(q, now = Date.now()) {
  if (!q) return null;
  if (q.blockedUntil && q.blockedUntil > now) {
    return { text: `Quota tado° épuisé · rechargé vers ${clock(q.blockedUntil)}`, level: 'out', alert: true };
  }
  if (q.remaining === null || q.remaining === undefined) return { text: 'Quota tado° : inconnu pour l’instant', level: 'ok', alert: false };
  const low = q.remaining <= q.reserve;
  return { text: `Quota tado° : ${q.remaining} requête${q.remaining > 1 ? 's' : ''} restante${q.remaining > 1 ? 's' : ''} aujourd’hui`
    + (q.estimated ? ' (estimation)' : ''), level: low ? 'low' : 'ok', alert: low };
}
