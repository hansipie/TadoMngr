/* Dashboard window: shows the summary built by the main process (src/dashboard.mjs). Read-only: no command, no request
   to tado°. Redrawn when the main process says something changed, and every 30 s for the ages ("3 min ago"). The
   summary carries the interface language chosen in the main window (renderer/i18n.js). */
const $ = id => document.getElementById(id);
let current = null;

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
const celsius = v => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' °C' : '— °C');
const setpoint = v => (Number.isFinite(v) ? v.toLocaleString(locale(), { maximumFractionDigits: 1 }) + ' °C' : '—');
function age(at, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return t('dash.justNow');
  if (minutes < 60) return t('dash.minutesAgo', { minutes });
  if (minutes < 24 * 60) return t('dash.hoursAgo', { hours: Math.floor(minutes / 60), minutes: String(minutes % 60).padStart(2, '0') });
  return t('dash.on', { date: new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) });
}

/* Small chart of the last hours (src/dashboard.mjs, CURVE_HOURS): heating periods as bands (stronger demand, darker
   band), the setpoint as a dashed step, the measured temperature as a line, broken where no value was recorded. */
const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 400, H = 70, LEFT = 30, TOP = 6, BOTTOM = 16, GAP_MS = 30 * 60000;
function svg(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent?.append(el);
  return el;
}
const hour = ms => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
function chart(curve, span, name) {
  const ranges = curve.ranges ?? [];
  const values = [...curve.temperature.map(p => p[1]), ...curve.target.map(i => i.value).filter(Number.isFinite),
    ...ranges.flatMap(b => [b.min, b.max])];
  let lo = values.length ? Math.min(...values) : 18, hi = values.length ? Math.max(...values) : 22;
  if (hi - lo < 2) { const mid = (hi + lo) / 2; lo = mid - 1; hi = mid + 1; }
  lo = Math.floor(lo); hi = Math.ceil(hi);
  const pw = W - LEFT, ph = H - TOP - BOTTOM;
  const x = t => LEFT + ((t - span.from) / (span.to - span.from)) * pw;
  const y = v => TOP + (1 - (v - lo) / (hi - lo)) * ph;
  const temps = curve.temperature.map(p => p[1]);
  const label = t('dash.chart', { name, source: t('dash.source.' + curve.source),
    ...(temps.length ? { min: celsius(Math.min(...temps)), max: celsius(Math.max(...temps)) } : {}),
    minutes: Math.round(curve.heat.reduce((s, i) => s + i.to - i.from, 0) / 60000),
    ...(ranges.length ? { range: `${celsius(ranges.at(-1).min)}–${celsius(ranges.at(-1).max)}` } : {}) });
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'dash-chart', role: 'img', 'aria-label': label });
  for (const i of curve.heat) {
    const band = svg('rect', { x: x(i.from), y: TOP, width: Math.max(x(i.to) - x(i.from), 1), height: ph, class: `heat level-${Math.min(i.value, 3)}` }, root);
    svg('title', {}, band).textContent = t('dash.heatBand', { from: hour(i.from), to: hour(i.to) });
  }
  for (const v of [lo, hi]) {
    svg('line', { x1: LEFT, x2: W, y1: y(v), y2: y(v), class: 'grid' }, root);
    svg('text', { x: LEFT - 4, y: y(v) + 3.5, 'text-anchor': 'end', class: 'tick' }, root).textContent = v + '°';
  }
  // Time marks on round times: every 3 hours over a long span, every hour, or every 15 minutes just after the
  // recording started (the axis then starts with it, see curveSpan).
  const length = span.to - span.from, step = length > 6 * 3600000 ? 3 * 3600000 : length > 2 * 3600000 ? 3600000 : 15 * 60000;
  const zone = new Date(span.from).getTimezoneOffset() * 60000;
  for (let t = Math.ceil((span.from - zone) / step) * step + zone; t < span.to; t += step) {
    if (t - span.from < 5 * 60000) continue;
    const d = new Date(t);
    svg('line', { x1: x(t), x2: x(t), y1: TOP, y2: TOP + ph, class: 'grid' }, root);
    svg('text', { x: x(t), y: H - 3, 'text-anchor': 'middle', class: 'tick' }, root).textContent =
      d.getMinutes() ? `${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}` : `${d.getHours()}h`;
  }
  // The thresholds in force: a band, under the setpoint sent, which is drawn fainter where a range drives it.
  for (const b of ranges) {
    const g = svg('g', { class: 'range' }, root);
    svg('rect', { x: x(b.from), y: y(b.max), width: Math.max(x(b.to) - x(b.from), 1), height: Math.max(y(b.min) - y(b.max), 1) }, g);
    for (const v of [b.min, b.max]) svg('line', { x1: x(b.from), x2: x(b.to), y1: y(v), y2: y(v) }, g);
    svg('title', {}, g).textContent = t('dash.rangeBand', { min: setpoint(b.min).replace(' °C', ''), max: setpoint(b.max).replace(' °C', ''),
      from: hour(b.from), to: hour(b.to) });
  }
  const paths = { target: '', 'target faint': '' };
  for (const i of curve.target) {
    if (!Number.isFinite(i.value)) continue;
    let at = i.from;
    const piece = (from, to, faint) => { if (to > from) paths[faint ? 'target faint' : 'target'] += `M${x(from).toFixed(1)} ${y(i.value).toFixed(1)}H${x(to).toFixed(1)}`; };
    for (const b of ranges) {
      if (b.to <= at || b.from >= i.to) continue;
      piece(at, b.from, false);
      piece(Math.max(at, b.from), Math.min(i.to, b.to), true);
      at = Math.min(i.to, b.to);
    }
    piece(at, i.to, false);
  }
  for (const [cls, d] of Object.entries(paths)) if (d) svg('path', { d, class: cls }, root);
  let line = '', prev = null;
  for (const [t, v] of curve.temperature) {
    line += (prev === null || t - prev > GAP_MS ? 'M' : 'L') + x(t).toFixed(1) + ' ' + y(v).toFixed(1);
    prev = t;
  }
  if (line) svg('path', { d: line, class: 'temp' }, root);
  // A value without a neighbour (the first sample, or after a gap) draws no line: it is shown as a dot.
  curve.temperature.forEach(([t, v], n, all) => {
    const alone = (n === 0 || t - all[n - 1][0] > GAP_MS) && (n === all.length - 1 || all[n + 1][0] - t > GAP_MS);
    if (alone) svg('circle', { cx: x(t), cy: y(v), r: 2.5, class: 'temp-dot' }, root);
  });
  return root;
}

function room(r, span) {
  const li = node('li', undefined, 'dash-room' + (r.online ? '' : ' offline') + (r.power === 'OFF' ? ' off' : ''));
  const name = node('span', r.name, 'dash-name');
  const temp = node('span', celsius(r.current), 'dash-temp');
  const target = node('span', r.power === 'OFF' ? t('dash.off') : '→ ' + setpoint(r.target), 'dash-target');
  const humidity = node('span', Number.isFinite(r.humidity) ? Math.round(r.humidity) + ' %' : '', 'dash-humidity');
  humidity.title = t('dash.humidity');
  const state = node('span', !r.online ? t('dash.offline') : r.heating ? t('dash.heat') : '', 'dash-state');
  if (r.online && r.heating) state.dataset.tone = 'heat';
  li.append(name, temp, target, humidity, state);
  if (r.curve && span) li.append(chart(r.curve, span, r.name));
  li.setAttribute('aria-label', t('dash.roomLabel', { name: r.name, temp: celsius(r.current), off: r.power === 'OFF', target: setpoint(r.target),
    ...(Number.isFinite(r.humidity) ? { humidity: Math.round(r.humidity) } : {}), offline: !r.online, heating: r.heating }));
  return li;
}

// Redrawing empties then refills the page: its height collapses meanwhile and the browser clamps the scroll
// position to the top. Remember it and put it back afterwards.
function keepScroll(draw) {
  const x = window.scrollX, y = window.scrollY;
  try { return draw(); } finally { if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y); }
}
function render(s = current) { keepScroll(() => drawSummary(s)); }
function drawSummary(s) {
  if (!s) return;
  current = s;
  // The main window's choice of language; the summary's own texts (status, alerts, quota) come in it already.
  if (s.language) setLanguage(s.language);
  $('dash-home').textContent = s.home ?? 'Dashboard';
  $('dash-status').textContent = s.status;
  $('dash-status').dataset.tone = s.outage || s.mode === 'local' ? 'local' : s.mode === 'cloud' ? 'cloud' : '';
  $('dash-live').hidden = !s.live;
  if (s.live) {
    $('dash-live').dataset.tone = 'live';
    $('dash-live').textContent = s.live.source === 'events' ? t('live.events') : t('live.polling');
    $('dash-live').title = t('dash.liveTitle') + (s.live.updatedAt ? t('dash.liveLast', { age: age(s.live.updatedAt) }) : '');
  }
  $('dash-presence').hidden = !s.presence;
  $('dash-presence').textContent = s.presence === 'away' ? t('dash.away') : t('dash.home');
  $('dash-presence').dataset.tone = s.presence ?? '';
  $('dash-empty').hidden = s.ready;
  $('dash-rooms').replaceChildren(...s.rooms.map(r => room(r, s.span)));
  // The legend says where the curves come from; without any, how they come.
  const drawn = s.rooms.filter(r => r.curve);
  $('dash-legend').hidden = !drawn.length;
  $('dash-legend-range').hidden = !drawn.some(r => r.curve.ranges?.length);
  const notes = [];
  if (!drawn.length) notes.push(t('dash.noCurve'));
  else {
    if (drawn.length < s.rooms.length) notes.push(t('dash.otherRooms'));
    if (s.span?.partial) notes.push(t('dash.partial', { time: hour(s.span.since) }));
  }
  $('dash-curves-note').hidden = !s.ready || !notes.length;
  $('dash-curves-note').textContent = notes.join(' ');
  const sources = new Set(drawn.map(r => r.curve.source));
  $('dash-legend-source').textContent = (s.span ? (s.span.partial ? t('dash.since', { time: hour(s.span.since) })
    : t('dash.lastHours', { hours: Math.round((s.span.to - s.span.from) / 3600000) })) : '')
    + [sources.has('bridge') || sources.has('mixed') ? t('dash.source.bridge') : null,
      sources.has('cloud') || sources.has('mixed') ? t('dash.source.cloud') : null].filter(Boolean).join(t('dash.and'));
  $('dash-alerts').replaceChildren(...s.alerts.map(text => node('li', text)));
  $('dash-quota').hidden = !s.quota || s.quota.alert;
  if (s.quota) $('dash-quota').textContent = s.quota.text;
  $('dash-age').textContent = s.readAt
    ? t('dash.readAt', { age: age(s.readAt) }) + (s.live?.updatedAt ? t('dash.bridgeAt', { age: age(s.live.updatedAt) }) : '')
      + t('dash.readNote')
    : '';
}

let pending = false, again = false;
async function load() {
  if (pending) { again = true; return; }
  pending = true;
  try {
    do {
      again = false;
      try {
        const result = await window.dashboard.summary();
        if (result.ok) render(result.value);
      } catch { /* the last summary stays shown */ }
    } while (again);
  } finally { pending = false; }
}

$('dash-open').addEventListener('click', () => { void window.dashboard.openApp(); });
window.dashboard.onUpdate(() => { void load(); });
setInterval(() => render(), 30000);
void load();
