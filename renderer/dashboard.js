/* Dashboard window: shows the summary built by the main process (src/dashboard.mjs). Read-only: no command, no request
   to tado°. Redrawn when the main process says something changed, and every 30 s for the ages ("il y a 3 min"). */
const $ = id => document.getElementById(id);
let current = null;

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
const celsius = v => (Number.isFinite(v) ? v.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' °C' : '— °C');
const setpoint = v => (Number.isFinite(v) ? v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' °C' : '—');
function age(t, now = Date.now()) {
  const minutes = Math.floor((now - t) / 60000);
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  if (minutes < 24 * 60) return `il y a ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
  return 'le ' + new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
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
const hour = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const SOURCE = { bridge: 'valeurs du bridge', cloud: 'rapports tado°', mixed: 'valeurs du bridge, trous comblés par les rapports tado°' };
function chart(curve, span, name) {
  const values = [...curve.temperature.map(p => p[1]), ...curve.target.map(i => i.value).filter(Number.isFinite)];
  let lo = values.length ? Math.min(...values) : 18, hi = values.length ? Math.max(...values) : 22;
  if (hi - lo < 2) { const mid = (hi + lo) / 2; lo = mid - 1; hi = mid + 1; }
  lo = Math.floor(lo); hi = Math.ceil(hi);
  const pw = W - LEFT, ph = H - TOP - BOTTOM;
  const x = t => LEFT + ((t - span.from) / (span.to - span.from)) * pw;
  const y = v => TOP + (1 - (v - lo) / (hi - lo)) * ph;
  const temps = curve.temperature.map(p => p[1]);
  const label = `${name}, ${SOURCE[curve.source]} : `
    + (temps.length ? `de ${celsius(Math.min(...temps))} à ${celsius(Math.max(...temps))}` : 'pas de température')
    + `, chauffe pendant ${Math.round(curve.heat.reduce((s, i) => s + i.to - i.from, 0) / 60000)} min`;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'dash-chart', role: 'img', 'aria-label': label });
  for (const i of curve.heat) {
    const band = svg('rect', { x: x(i.from), y: TOP, width: Math.max(x(i.to) - x(i.from), 1), height: ph, class: `heat level-${Math.min(i.value, 3)}` }, root);
    svg('title', {}, band).textContent = `Chauffe ${hour(i.from)}–${hour(i.to)}`;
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
  let target = '';
  for (const i of curve.target) if (Number.isFinite(i.value)) target += `M${x(i.from).toFixed(1)} ${y(i.value).toFixed(1)}H${x(i.to).toFixed(1)}`;
  if (target) svg('path', { d: target, class: 'target' }, root);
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
  const target = node('span', r.power === 'OFF' ? 'Éteint' : '→ ' + setpoint(r.target), 'dash-target');
  const humidity = node('span', Number.isFinite(r.humidity) ? Math.round(r.humidity) + ' %' : '', 'dash-humidity');
  humidity.title = 'Humidité';
  const state = node('span', !r.online ? 'Hors ligne' : r.heating ? 'Chauffe' : '', 'dash-state');
  if (r.online && r.heating) state.dataset.tone = 'heat';
  li.append(name, temp, target, humidity, state);
  if (r.curve && span) li.append(chart(r.curve, span, r.name));
  li.setAttribute('aria-label', `${r.name} : ${celsius(r.current)}, ${r.power === 'OFF' ? 'éteint' : 'consigne ' + setpoint(r.target)}`
    + (Number.isFinite(r.humidity) ? `, humidité ${Math.round(r.humidity)} %` : '') + (!r.online ? ', hors ligne' : r.heating ? ', chauffe' : ''));
  return li;
}

function render(s = current) {
  if (!s) return;
  current = s;
  $('dash-home').textContent = s.home ?? 'Dashboard';
  $('dash-status').textContent = s.status;
  $('dash-status').dataset.tone = s.outage || s.mode === 'local' ? 'local' : s.mode === 'cloud' ? 'cloud' : '';
  $('dash-live').hidden = !s.live;
  if (s.live) {
    $('dash-live').dataset.tone = 'live';
    $('dash-live').textContent = s.live.source === 'events' ? 'Temps réel' : 'Quasi temps réel';
    $('dash-live').title = 'Valeurs du bridge en HomeKit, sans quota tado°.'
      + (s.live.updatedAt ? ' Dernière valeur reçue ' + age(s.live.updatedAt) + '.' : '');
  }
  $('dash-presence').hidden = !s.presence;
  $('dash-presence').textContent = s.presence === 'away' ? 'Présence : maison en mode absent' : 'Présence : à la maison';
  $('dash-presence').dataset.tone = s.presence ?? '';
  $('dash-empty').hidden = s.ready;
  $('dash-rooms').replaceChildren(...s.rooms.map(r => room(r, s.span)));
  // The legend says where the curves come from; without any, how they come.
  const drawn = s.rooms.filter(r => r.curve);
  $('dash-legend').hidden = !drawn.length;
  const notes = [];
  if (!drawn.length) notes.push('Pas de courbe pour l’instant : elles viennent des valeurs du bridge, que Tado° Manager '
    + 'enregistre au fil de l’eau, et des rapports tado°, lus pour combler les trous (au plus une fois par heure).');
  else {
    if (drawn.length < s.rooms.length) notes.push('Pas de courbe pour les autres pièces : aucune valeur sur cette période.');
    if (s.span?.partial) notes.push(`Aucune valeur avant ${hour(s.span.since)} sur les 12 dernières heures, ni du bridge `
      + 'ni des rapports tado° (pas encore lus, ou quota réservé aux commandes) : les courbes s’allongent au fil du temps.');
  }
  $('dash-curves-note').hidden = !s.ready || !notes.length;
  $('dash-curves-note').textContent = notes.join(' ');
  const sources = new Set(drawn.map(r => r.curve.source));
  $('dash-legend-source').textContent = (s.span ? (s.span.partial ? `depuis ${hour(s.span.since)} · `
    : `${Math.round((s.span.to - s.span.from) / 3600000)} dernières heures · `) : '')
    + [sources.has('bridge') || sources.has('mixed') ? 'valeurs du bridge' : null,
      sources.has('cloud') || sources.has('mixed') ? 'rapports tado°' : null].filter(Boolean).join(' et ');
  $('dash-alerts').replaceChildren(...s.alerts.map(text => node('li', text)));
  $('dash-quota').hidden = !s.quota || s.quota.alert;
  if (s.quota) $('dash-quota').textContent = s.quota.text;
  $('dash-age').textContent = s.readAt
    ? `Dernière lecture des pièces ${age(s.readAt)}` + (s.live?.updatedAt ? ` · bridge ${age(s.live.updatedAt)}` : '')
      + '. Le dashboard ne lit tado° que pour combler les trous des courbes, au plus une fois par heure.'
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
