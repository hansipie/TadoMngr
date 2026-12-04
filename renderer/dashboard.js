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

function room(r) {
  const li = node('li', undefined, 'dash-room' + (r.online ? '' : ' offline') + (r.power === 'OFF' ? ' off' : ''));
  const name = node('span', r.name, 'dash-name');
  const temp = node('span', celsius(r.current), 'dash-temp');
  const target = node('span', r.power === 'OFF' ? 'Éteint' : '→ ' + setpoint(r.target), 'dash-target');
  const humidity = node('span', Number.isFinite(r.humidity) ? Math.round(r.humidity) + ' %' : '', 'dash-humidity');
  humidity.title = 'Humidité';
  const state = node('span', !r.online ? 'Hors ligne' : r.heating ? 'Chauffe' : '', 'dash-state');
  if (r.online && r.heating) state.dataset.tone = 'heat';
  li.append(name, temp, target, humidity, state);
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
  $('dash-rooms').replaceChildren(...s.rooms.map(room));
  $('dash-alerts').replaceChildren(...s.alerts.map(text => node('li', text)));
  $('dash-quota').hidden = !s.quota || s.quota.alert;
  if (s.quota) $('dash-quota').textContent = s.quota.text;
  $('dash-age').textContent = s.readAt
    ? `Dernière lecture des pièces ${age(s.readAt)}` + (s.live?.updatedAt ? ` · bridge ${age(s.live.updatedAt)}` : '')
      + '. Le dashboard ne fait aucune requête à tado°.'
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
