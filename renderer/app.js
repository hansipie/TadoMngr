/* No network or credentials here: only the narrowly scoped preload API. */
const $ = id => document.getElementById(id);
let homes = [], activeHome = null, rooms = [], busy = false, localMode = false;
const messages = {
  NOT_CONNECTED: 'Connectez-vous à tado°.', LOGIN_REQUIRED: 'Votre session a expiré. Reconnectez-vous.',
  LOGIN_CANCELLED: 'Connexion annulée.', LOGIN_DENIED: 'Connexion refusée par tado°.',
  INVALID_CALLBACK: 'Réponse de connexion invalide ou expirée.', LOGIN_TIMEOUT: 'Délai de connexion dépassé.',
  LOGIN_LOAD_FAILED: 'Impossible de charger la page de connexion.',
  INVALID_DEVICE_RESPONSE: 'Réponse inattendue de tado° pour le code d’appareil. Réessayez plus tard.',
  BUSY: 'Une opération est déjà en cours.',
  NETWORK_ERROR: 'Connexion réseau impossible.',
  TIMEOUT: 'Délai dépassé : tado° n’a pas répondu.',
  RATE_LIMITED: 'Quota API atteint. Attendez avant de réessayer.',
  HTTP_ERROR: 'La requête a été refusée par tado°.',
  INVALID_TEMPERATURE: 'Consigne hors limites ou pas de température incorrect.',
  INVALID_DURATION: 'Durée invalide (entre une minute et 24 heures).',
  INVALID_HOME_CLAIMS: 'La liste des maisons est absente du jeton. Cette version nécessite une adaptation.',
  ROOM_NOT_CONTROLLABLE: 'Pièce hors ligne, non prise en charge ou capacités inconnues.',
  HOME_NOT_ALLOWED: 'Maison inaccessible avec cette session.',
  SESSION_CHANGED: 'La session a changé. Reconnectez-vous.',
  INVALID_PIN: 'Code d’appairage invalide : 8 chiffres, au format 123-45-678.',
  INVALID_ADDRESS: 'Adresse invalide : seule une adresse du réseau local (192.168.x.x, 10.x.x.x…) et un port sont acceptés.',
  LOCAL_BRIDGE_UNKNOWN: 'Bridge introuvable : relancez la recherche.',
  LOCAL_PAIRING_FAILED: 'Appairage refusé : code incorrect, ou bridge encore appairé à un autre contrôleur HomeKit.',
  LOCAL_ALREADY_PAIRED: 'Un bridge est déjà appairé. Oubliez-le d’abord.',
  LOCAL_NOT_PAIRED: 'Aucun bridge appairé.',
  LOCAL_NOT_CONNECTED: 'Mode local non connecté.',
  LOCAL_UNREACHABLE: 'Bridge injoignable sur le réseau local. Vérifiez qu’il est allumé et sur le même réseau.',
  LOCAL_WRITE_FAILED: 'Le bridge a refusé ou n’a pas confirmé la commande. Actualisez avant de réessayer.',
  LOCAL_INVALID_RESPONSE: 'Réponse HomeKit inattendue du bridge.',
  LOCAL_UNSUPPORTED: 'Fonction indisponible en mode local.',
  LOCAL_RESUME_UNSUPPORTED: 'Ce thermostat ne propose pas de mode automatique en HomeKit.',
  LOCAL_GENERATION: 'Le mode local ne prend en charge que les maisons tado° classiques (bridge V3+).',
  LOCAL_STORAGE_UNAVAILABLE: 'Aucun trousseau sécurisé disponible (GNOME Keyring, KWallet…) : l’appairage ne peut pas être enregistré chiffré.',
  LOCAL_STORAGE_CORRUPT: 'Appairage enregistré illisible (trousseau changé ?). Oubliez le bridge puis appairez-le de nouveau.',
  LOCAL_STORAGE_FAILED: 'Impossible d’enregistrer l’appairage.',
  LOCAL_MAP_REQUIRED: 'Affichez d’abord les pièces de cette maison pour relier le bridge à ses pièces.',
  SNAPSHOT_REQUIRED: 'Affichez d’abord les pièces de cette maison.',
  INVALID_SCHEDULE: 'Programme tado° inattendu : copie refusée pour ne rien deviner.',
  INVALID_RESPONSE: 'Réponse de tado° dans un format inattendu.', INVALID_JSON: 'Réponse de tado° illisible.',
  INVALID_TOKEN: 'Session tado° enregistrée inutilisable. Reconnectez-vous.',
  CLASSIC_ONLY: 'Fonction disponible seulement pour les maisons tado° classiques.',
  DEVICE_NOT_ALLOWED: 'Appareil inaccessible avec cette session.',
  UNSUPPORTED_DEVICE_ACTION: 'Action non prise en charge par cet appareil.',
  INVALID_AC_MODE: 'Mode de climatisation non pris en charge par cette pièce.',
  INVALID_AC_OPTION: 'Réglage de climatisation non pris en charge par cette pièce.',
  SCHEDULE_NOT_LOADED: 'Programme tado° pas encore chargé. Actualisez puis réessayez.',
  TIMETABLE_NOT_LOADED: 'Programme tado° pas encore chargé. Actualisez puis réessayez.',
  LOCAL_EVENTS_FAILED: 'Le bridge refuse les mises à jour en temps réel : ses valeurs sont relues périodiquement.',
  INTERNAL_ERROR: 'Erreur interne de Tado° Manager. Le détail est écrit dans le terminal qui l’a lancé.',
};
/* The calls that send a command to tado° (the same list as the main process's quota). When one fails on the way,
   tado° may still have applied it: only then does the message say so. */
const SENDS_COMMAND = new Set(['command', 'homeAction', 'identify']);
const MAYBE_APPLIED = ' La commande a peut-être été appliquée : actualisez avant de la renvoyer.';
/* What the page says for an error. A code without its own text shows the code, so it can be reported; an INVALID_…
   one is a request Tado° Manager refused itself before sending (a bug, not a tado° answer). An exception of the page
   itself (no code) shows its type and message: they hold no account data. */
function errorText(error) {
  const code = error?.message ?? '';
  if (!/^[A-Z][A-Z_]+$/.test(code)) {
    console.error(error);
    return 'Erreur dans l’interface de Tado° Manager : ' + `${error?.name ?? 'Error'}: ${code}`.slice(0, 200) + '.';
  }
  if (messages[code]) return messages[code] + (error.command && ['NETWORK_ERROR', 'TIMEOUT'].includes(code) ? MAYBE_APPLIED : '');
  if (code.startsWith('INVALID_')) return `Demande refusée par Tado° Manager avant tout envoi à tado° (code ${code}).`;
  return `Réponse inattendue (code ${code}). Réessayez après avoir vérifié votre connexion.`;
}
function say(text, error = false) { $('message').textContent = text; $('message').className = error ? 'error' : ''; }
/* Bumped by a sign-out, which stays possible while an operation runs: that operation is abandoned, and nothing it
   receives afterwards reaches the page (its next call() fails silently, its error is not shown). */
let epoch = 0;
async function call(method, ...args) {
  const at = epoch;
  const result = await window.tado[method](...args);
  if (at !== epoch) throw new Error('STALE');
  if (result.quota) renderQuota(result.quota);
  if (!result.ok) {
    const error = new Error(result.error.code);
    error.detail = result.error;
    error.command = SENDS_COMMAND.has(method);
    throw error;
  }
  return result.value;
}
async function run(work) {
  if (busy) return;
  busy = true;
  const at = epoch;
  lock();
  try { await work(); }
  catch (error) {
    if (at !== epoch) return;
    const detail = error.detail;
    say(errorText(error)
      + (detail?.status ? ' (HTTP ' + detail.status + ')' : '')
      + (detail?.retryAfter != null ? ' Réessai après ' + detail.retryAfter + ' s.' : ''), true);
  } finally { if (at === epoch) { busy = false; lock(); } }
}
function lock() {
  // data-free controls (cancelling a pending login) stay usable while an operation runs.
  document.querySelectorAll('button, select, input').forEach(el => {
    el.disabled = el.dataset.free === 'true' ? false : busy || el.dataset.blocked === 'true';
  });
  // The setpoint knobs are not form controls: they are turned off by aria-disabled.
  document.querySelectorAll('.knob, .span-slider').forEach(control => control.setAttribute('aria-disabled', String(busy)));
}
function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function numeric(value) { return Number.isFinite(value) ? value.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : '—'; }
const knownAway = new Map();
async function refresh() {
  if (!activeHome) return;
  say('Lecture des pièces…');
  rooms = await call('snapshot', activeHome.id, activeHome.generation);
  // Rooms just commanded: what the command set stands, even against a reading that still gives the old state; where
  // the command left the values unknown, the reading gives them.
  for (const room of rooms) {
    const expected = settling.get(settleKey(room));
    if (!expected || Date.now() > expected.until) continue;
    // Back on the programme: a reading that still shows the manual command is older than it.
    if (expected.resumed && room.manual) { Object.assign(room, { manual: false, power: null, target: null, heatingPower: null }); continue; }
    if (expected.power === null) { if (!expected.resumed || !room.manual) expectCloud(room); continue; }
    const agrees = room.power === expected.power && (expected.power === 'OFF' || expected.target === null
      || (Number.isFinite(room.target) && Math.abs(room.target - expected.target) < 0.05));
    if (!agrees) Object.assign(room, { manual: true, power: expected.power, until: expected.ends,
      ...(expected.target !== null ? { target: expected.target } : {}) });
  }
  // tado° X readings do not give the presence: the last one known (from a home action) is kept.
  if (rooms.every(r => r.away == null) && knownAway.has(activeHome.id)) for (const room of rooms) room.away = knownAway.get(activeHome.id);
  else if (rooms.some(r => r.away != null)) knownAway.set(activeHome.id, rooms.some(r => r.away === true));
  renderRooms();
  updateHistoryCost(); void updateCosts();
  $('updated').textContent = 'Mis à jour à ' + new Date().toLocaleTimeString('fr-FR');
  say(rooms.length ? '' : 'Aucune pièce trouvée.');
  // A cloud reading can be older than what the bridge has pushed since: the live values stay on top.
  await pullLive();
  await updateCopy();
  // The relay setting needs the home (CLASSIC) and the pairing: decided once the home is known.
  if (!localMode) { await loadAutopilot(); await loadReconcile(); }
}

/* Real time from the bridge (HomeKit), in both modes, without quota. The main process only says that values
   changed; the page then asks for those of the home shown and updates the cards in place (never under a
   setpoint being typed). In cloud mode, the badge (manual / programme) still comes from the last tado° reading. */
const LIVE_FIELDS = ['online', 'current', 'humidity', 'target', 'power', 'heating', 'lowBattery', 'homekitMode'];
let livePulling = false, liveAgain = false;
async function pullLive() {
  if (!activeHome || activeHome.generation !== 'CLASSIC') { showLive(null); return; }
  if (livePulling) { liveAgain = true; return; }
  livePulling = true;
  try {
    do {
      liveAgain = false;
      let data;
      try { data = await call('live', activeHome.id); } catch { showLive(null); return; }
      applyLive(data);
    } while (liveAgain);
  } finally { livePulling = false; }
}
/* After a cloud command, the bridge learns the new state late (tado° passes it on after a while): until then it pushes
   the old power and setpoint, which would undo on the cards what tado° has already applied. So, for a few minutes
   after a command, the cloud is the reference for those values: what the bridge says is ignored until it agrees
   (it has caught up). The expected values are those the command sets. A tado° reading taken just after can itself
   still give the old state: it does not undo them either. When a command leaves them unknown (programme, presence),
   only the values from before the command are held back: anything else from the bridge is the new state. */
const SETTLE_MS = 5 * 60000, UNKNOWN_SETTLE_MS = 2 * 60000;
const settling = new Map();
const settleKey = room => `${activeHome?.id}:${room.id}`;
function expectCloud(room, known = true, resumed = false, before = null) {
  settling.set(settleKey(room), { until: Date.now() + (known ? SETTLE_MS : UNKNOWN_SETTLE_MS), resumed, before,
    power: known ? room.power ?? null : null, target: known && room.power !== 'OFF' ? room.target ?? null : null,
    ends: known ? room.until ?? null : null });
}
// Whether the bridge's power and setpoint for this room are older than the cloud's (and must be ignored).
function bridgeLags(room, patch) {
  const key = settleKey(room), expected = settling.get(key);
  if (!expected) return false;
  if (Date.now() > expected.until) { settling.delete(key); return false; }
  if (expected.power === null) {
    // Unknown new state: only a repeat of the old one is held back; anything else means the bridge has caught up.
    const old = expected.before;
    const same = old && (patch.power == null || patch.power === old.power)
      && (old.power === 'OFF' || patch.target == null || !Number.isFinite(old.target) || Math.abs(patch.target - old.target) < 0.05);
    if (!same) settling.delete(key);
    return !!same;
  }
  const powerOk = patch.power == null || patch.power === expected.power;
  const targetOk = expected.power === 'OFF' || expected.target === null || patch.target == null
    || Math.abs(patch.target - expected.target) < 0.05;
  if (powerOk && targetOk) { settling.delete(key); return false; }
  return true;
}
function applyLive({ source, updatedAt, rooms: values }) {
  showLive(source, updatedAt);
  if (!source) return;
  // Today's charts continue with the same values (history.js).
  liveHistory(values);
  for (const patch of values) {
    const room = rooms.find(r => r.id === patch.id);
    if (!room) continue;
    // An offline reading never hides the last cloud values.
    if (!patch.online && !room.local) continue;
    const before = room.current;
    // In cloud mode, a value the bridge does not have (null: not exposed in HomeKit, or not read yet) never hides
    // the cloud's.
    const lagging = !room.local && bridgeLags(room, patch);
    for (const key of LIVE_FIELDS) {
      if (!(key in patch)) continue;
      if (lagging && ['power', 'target', 'heating'].includes(key)) continue;
      if (room.local || (patch[key] !== null && !['online', 'homekitMode', 'lowBattery'].includes(key))) room[key] = patch[key];
    }
    // In cloud mode the bridge says only whether the room heats: a power read earlier from tado° must not contradict it.
    if (!room.local && !lagging && patch.heating === false) room.heatingPower = 0;
    if (!room.local && !lagging && patch.heating === true && !(room.heatingPower > 0)) room.heatingPower = null;
    const card = $('rooms').querySelector(`article[data-room="${room.id}"]`);
    if (!card) continue;
    showState(card, room);
    // Never under a form being filled in: an open card keeps what the user set.
    if (card.knob && !card.classList.contains('flipped')) {
      if (room.power === 'OFF') card.knob.value = 'OFF';
      else if (Number.isFinite(room.target)) card.knob.value = room.target;
    }
    if (before !== room.current) {
      card.classList.add('live-flash');
      setTimeout(() => card.classList.remove('live-flash'), 1500);
    }
  }
}
function showLive(source, updatedAt) {
  const pill = $('sb-live');
  pill.hidden = !source;
  if (!source) return;
  pill.dataset.tone = 'live';
  pill.textContent = source === 'events' ? 'Temps réel' : 'Quasi temps réel';
  pill.title = (source === 'events' ? 'Valeurs poussées par le bridge en HomeKit, sans quota tado°.'
    : 'Valeurs lues sur le bridge en HomeKit toutes les 30 s, sans quota tado°.')
    + (updatedAt ? ' Dernière valeur reçue à ' + new Date(updatedAt).toLocaleTimeString('fr-FR') + '.' : '');
}

/* Programme copy for the local mode: offered in cloud mode, for a classic home, once a bridge is paired. */
async function updateCopy() {
  const show = !localMode && activeHome?.generation === 'CLASSIC';
  let status = null;
  if (show) { try { status = await call('localStatus'); } catch { /* informative only */ } }
  const visible = !!status?.paired && !status.problem;
  $('ap-copy').hidden = !visible;
  if (!visible) return;
  const home = status.homes.find(h => h.id === activeHome.id);
  let cost = '';
  try {
    const c = await call('estimate', 'copy', [activeHome.id]);
    cost = ` · coût ${c.atLeast ? 'au moins ' : '≈ '}${c.requests} requête${c.requests > 1 ? 's' : ''}`;
  } catch { /* informative only */ }
  $('copy-info').textContent = (home?.copiedAt
    ? `Copie du ${new Date(home.copiedAt).toLocaleString('fr-FR')} (${home.programmes} pièce${home.programmes > 1 ? 's' : ''})`
    : 'Aucune copie des programmes') + cost;
}
$('copy-schedules').addEventListener('click', () => run(async () => {
  say('Copie des programmes tado° pour le mode local…');
  const result = await call('copySchedules', activeHome.id);
  say(`Programmes copiés pour ${result.rooms} pièce${result.rooms > 1 ? 's' : ''}.`
    + (result.failed.length ? ` Non copiés : ${result.failed.join(', ')}.` : ''), result.failed.length > 0);
  await updateCopy();
}));
async function loadHomes() {
  $('retry-homes').hidden = true;
  try { homes = await call('homes'); }
  catch (error) {
    // Without the homes there is no toolbar: keep a way to try again (not after a sign-out, see epoch).
    if (error.message !== 'STALE') $('retry-homes').hidden = false;
    throw error;
  }
  $('homes').replaceChildren(...homes.map(home => {
    const option = node('option', home.name);
    option.value = String(home.id);
    return option;
  }));
  activeHome = homes[0] ?? null;
  $('toolbar').hidden = !activeHome; $('statusbar').hidden = !activeHome;
  if (!activeHome) { $('rooms').replaceChildren(); say('Aucune maison accessible.'); return; }
  $('generation').textContent = activeHome.generation === 'LINE_X' ? 'tado° X' : 'Classique';
  await refresh();
}
const HOMEKIT_MODES = { HEAT: 'HomeKit : chauffe', AUTO: 'HomeKit : automatique', OFF: 'HomeKit : arrêt', COOL: 'HomeKit : froid' };
const badgeText = room => (!room.online ? 'Hors ligne' : room.local ? HOMEKIT_MODES[room.homekitMode] ?? 'HomeKit'
  : room.manual ? manualText(room) : room.away ? 'Absent' : 'Programme automatique');
// A manual command, with its end when tado° gives it; a setpoint at the room's maximum is a boost.
function manualText(room) {
  const boost = room.power !== 'OFF' && Number.isFinite(room.target) && Number.isFinite(room.scale?.max) && room.target >= room.scale.max;
  const until = Number.isFinite(room.until) && room.until > Date.now() ? ' jusqu’à ' + clockTime(room.until) : '';
  return (boost ? 'Boost' : room.power === 'OFF' ? 'Éteint' : 'Commande manuelle') + until;
}
const detailsText = room => 'Humidité ' + numeric(room.humidity) + ' % · Consigne '
  + (room.power === 'OFF' ? 'OFF' : numeric(room.target) + ' °C') + (room.heating ? ' · Chauffe en cours' : '');
/* Heating intensity in three states. In the cloud, from the power tado° asks of the room's valves; over HomeKit,
   which gives no power, only whether the room heats. 0: no heating, 1: moderate (up to 50 %), 2: strong (above 50 %).
   null: unknown, no icon. */
function heatLevel(room) {
  if (room.power === 'OFF') return 0;
  if (Number.isFinite(room.heatingPower)) return room.heatingPower === 0 ? 0 : room.heatingPower <= 50 ? 1 : 2;
  return room.heating === true ? 1 : room.heating === false ? 0 : null;
}
const HEAT_TITLES = ['Pas de chauffe', 'Chauffe modérée', 'Chauffe forte'];
const FLAME = 'M12 2.5c.4 3.2 2.6 4.9 4.3 7.1A7.1 7.1 0 1 1 5.3 11c.8-1.6 2.2-2.6 2.5-4.6 1.5 1.1 2.3 2.6 2.4 4.2C11.8 8.6 12.5 5.6 12 2.5z';
const CORE = 'M12 12.6c1.3 1.4 2.6 2.6 2.6 4.4a2.6 2.6 0 0 1-5.2 0c0-1.3.7-2.1 1.5-2.8.3.6.7 1 1.1 1.1-.2-.9-.3-1.7 0-2.7z';
function heatIcon(room) {
  const level = heatLevel(room);
  const wrap = node('span', undefined, 'heat');
  if (level === null) { wrap.hidden = true; return wrap; }
  wrap.dataset.level = String(level);
  const title = HEAT_TITLES[level] + (Number.isFinite(room.heatingPower) && room.power !== 'OFF' ? ` (${room.heatingPower} %)`
    : level === 1 && room.local ? ' (intensité non fournie en HomeKit)' : '');
  wrap.title = title;
  wrap.setAttribute('role', 'img');
  wrap.setAttribute('aria-label', title);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  for (const [d, className] of level === 2 ? [[FLAME, 'flame'], [CORE, 'core']] : [[FLAME, 'flame']]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); path.setAttribute('class', className);
    svg.append(path);
  }
  wrap.append(svg);
  return wrap;
}

/* Card colour from the temperature shown: blue when cold, teal around comfort, amber, orange then red when warm. The
   colour is interpolated between these stops, except from teal to amber: a blend of the two is a muddy khaki, so the
   card switches at 21 °C. It gets a soft tint, a border and an ink for the reading, set as CSS variables (CSSOM,
   allowed by the CSP). No reading: the neutral card. */
const TONE_STOPS = [[14, [59, 125, 216]], [17, [47, 160, 200]], [19.5, [26, 150, 128]], [20.95, [26, 150, 128]],
  [21, [226, 160, 30]], [23, [232, 118, 36]], [25, [214, 72, 38]]];
const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
function toneOf(celsius) {
  if (!Number.isFinite(celsius)) return null;
  const c = Math.min(Math.max(celsius, TONE_STOPS[0][0]), TONE_STOPS.at(-1)[0]);
  const i = Math.max(0, TONE_STOPS.findIndex(([t]) => t >= c) - 1);
  const [[t0, a], [t1, b]] = [TONE_STOPS[i], TONE_STOPS[i + 1]];
  return mixRgb(a, b, (c - t0) / (t1 - t0));
}
// A room switched off is greyed: no temperature colour, whatever it reads.
function paintCard(card, room) {
  const off = room.power === 'OFF';
  card.classList.toggle('off', off);
  const tone = off ? null : toneOf(room.current);
  // Only the tone is set here: the tint, border and ink are mixed from it in the style sheet, per theme.
  if (tone) card.style.setProperty('--tone', `rgb(${tone})`); else card.style.removeProperty('--tone');
  card.classList.toggle('toned', !!tone);
}

// The front's state fields, updated in place (live values, acknowledged command).
function showState(card, room) {
  card.querySelector('.temperature').textContent = numeric(room.current) + ' °C';
  paintCard(card, room);
  card.querySelector('.details').textContent = detailsText(room);
  card.querySelector('.heat')?.replaceWith(heatIcon(room));
  card.querySelector('.badge').textContent = badgeText(room);
}

/* What an acknowledged cloud command changes in the room, until the next reading. The bridge pushes power and setpoint
   in real time, but never whether tado° follows its programme: without this, the badge would keep the state from
   before the command. Back on the programme, the power and setpoint it applies are unknown until a reading (or the
   bridge) gives them: an "off" left from the overlay is dropped. Local mode follows the bridge alone: nothing to do.
   Returns whether the room changed. */
function acknowledged(room, action, power, celsius) {
  if (room.local) return false;
  const before = { power: room.power, target: room.target };
  if (action === 'resume') {
    room.manual = false;
    if (room.power === 'OFF') { room.power = null; room.target = null; room.heatingPower = null; }
  } else if (power === 'OFF') {
    Object.assign(room, { manual: true, power: 'OFF', heatingPower: 0 });
  } else {
    Object.assign(room, { manual: true, power: 'ON', target: celsius });
  }
  // Back on the programme, what it applies is not known yet: the next reading tells.
  expectCloud(room, action !== 'resume', action === 'resume', before);
  return true;
}

/* Setpoint knob (potentiometer): a 270° dial. Its first notch, bottom left, is OFF (the room switched off); a small gap
   follows, then the room's minimum, which attracts the pointer, up to its maximum, bottom right. Turned by dragging
   around it or with the wheel, in 0.5 °C notches; the arrow keys move by the room's own step, Page Up / Page Down by 1 °C,
   going down from the minimum reaches OFF; Home is OFF, End the maximum, Enter validates the form. The arc takes the
   colour of the setpoint, as the cards do for the temperature. Exposed as a slider to assistive technologies. */
// Shared with history.js (loaded after this file): declared here only.
const SVG_NS = 'http://www.w3.org/2000/svg';
const KNOB_OFF = -135, KNOB_MIN = -112, KNOB_MAX = 135, KNOB_NOTCH = 0.5, KNOB_MAGNET = 9; // angles in degrees
function svgNode(tag, attributes) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
  return el;
}
// Point of the dial at an angle in degrees, 0 at the top, clockwise.
const dialPoint = (angle, r) => [60 + r * Math.sin(angle * Math.PI / 180), 60 - r * Math.cos(angle * Math.PI / 180)];
function arcPath(r, from, to) {
  const [x0, y0] = dialPoint(from, r), [x1, y1] = dialPoint(to, r);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}
function createKnob({ min, max, step, value, label, onEnter }) {
  const decimals = Math.max(0, (String(step).split('.')[1] ?? '').length);
  const clamp = v => Math.min(max, Math.max(min, v));
  const snap = (v, by) => clamp(Number((Math.round((v - min) / by) * by + min).toFixed(decimals)));
  const knob = node('div', undefined, 'knob');
  knob.tabIndex = 0;
  knob.setAttribute('role', 'slider');
  knob.setAttribute('aria-label', label);
  knob.setAttribute('aria-valuemin', String(min)); knob.setAttribute('aria-valuemax', String(max));
  const svg = svgNode('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' });
  const offMark = svgNode('circle', { cx: dialPoint(KNOB_OFF, 50)[0], cy: dialPoint(KNOB_OFF, 50)[1], r: 5.5, class: 'knob-off' });
  svg.append(offMark, svgNode('path', { d: arcPath(50, KNOB_MIN, KNOB_MAX), class: 'knob-track', pathLength: 100 }));
  const fill = svgNode('path', { d: arcPath(50, KNOB_MIN, KNOB_MAX), class: 'knob-fill', pathLength: 100 });
  const body = svgNode('circle', { cx: 60, cy: 60, r: 36, class: 'knob-body' });
  const pointer = svgNode('g', { class: 'knob-pointer' });
  pointer.append(svgNode('circle', { cx: 60, cy: 31, r: 3.6 }));
  svg.append(fill, body, pointer);
  const reading = node('span', undefined, 'knob-reading');
  const number = node('span', '', 'knob-number');
  const unit = node('span', '°C', 'knob-unit');
  reading.append(number, unit);
  // Labels around the dial, at their own angle: OFF, the minimum, the maximum.
  const bounds = [[KNOB_OFF, 'OFF', 'knob-label-off'], [KNOB_MIN, numeric(min)], [KNOB_MAX, numeric(max)]].map(([angle, text, className]) => {
    const tag = node('span', text, 'knob-label' + (className ? ' ' + className : ''));
    const [x, y] = dialPoint(angle, 67);
    tag.style.setProperty('--x', `${x / 1.2}%`); tag.style.setProperty('--y', `${y / 1.2}%`);
    return tag;
  });
  knob.append(svg, reading, ...bounds);

  let off = value === 'OFF', current = off ? min : clamp(value);
  const show = () => {
    const ratio = off ? 0 : (current - min) / (max - min);
    fill.setAttribute('stroke-dasharray', `${ratio * 100} 100`);
    knob.classList.toggle('off', off);
    const tone = toneOf(current);
    // OFF: the pointer and its notch turn grey, like the card of a room switched off.
    if (off) knob.style.setProperty('--knob-tone', 'var(--knob-off)');
    else if (tone) knob.style.setProperty('--knob-tone', `rgb(${tone})`);
    pointer.setAttribute('transform', `rotate(${off ? KNOB_OFF : KNOB_MIN + ratio * (KNOB_MAX - KNOB_MIN)} 60 60)`);
    number.textContent = off ? 'OFF' : numeric(current);
    unit.hidden = off;
    knob.setAttribute('aria-valuenow', String(current));
    knob.setAttribute('aria-valuetext', off ? 'Éteint' : numeric(current) + ' °C');
  };
  const set = v => { off = v === 'OFF'; if (!off) current = clamp(v); show(); };
  // One move down from the minimum is OFF; one move up from OFF is the minimum.
  const shift = (by, notch) => {
    if (off) { if (by > 0) set(min); return; }
    if (by < 0 && current <= min) { set('OFF'); return; }
    set(snap(current + by, notch));
  };
  const disabled = () => knob.getAttribute('aria-disabled') === 'true';

  // Dragging: the value follows the angle of the pointer around the centre. Before the middle of the gap it is OFF; just
  // past the gap, the minimum holds the pointer (magnet); the opening at the bottom clamps to the nearer end.
  const fromPointer = event => {
    const box = svg.getBoundingClientRect();
    const dx = event.clientX - (box.left + box.width / 2), dy = event.clientY - (box.top + box.height / 2);
    let angle = Math.atan2(dx, -dy) * 180 / Math.PI;
    if (angle > KNOB_MAX + (180 - KNOB_MAX) / 2 || angle < KNOB_OFF) angle = angle > 0 ? KNOB_MAX : KNOB_OFF;
    else if (angle > KNOB_MAX) angle = KNOB_MAX;
    if (angle < (KNOB_OFF + KNOB_MIN) / 2) set('OFF');
    else if (angle < KNOB_MIN + KNOB_MAGNET) set(min);
    else set(snap(min + (angle - KNOB_MIN) / (KNOB_MAX - KNOB_MIN) * (max - min), KNOB_NOTCH));
  };
  knob.addEventListener('pointerdown', event => {
    if (disabled() || event.button !== 0) return;
    event.preventDefault();
    knob.focus({ preventScroll: true });
    knob.setPointerCapture(event.pointerId);
    knob.classList.add('turning');
    fromPointer(event);
  });
  knob.addEventListener('pointermove', event => { if (knob.hasPointerCapture(event.pointerId)) fromPointer(event); });
  const release = event => { if (knob.hasPointerCapture(event.pointerId)) knob.releasePointerCapture(event.pointerId); knob.classList.remove('turning'); };
  knob.addEventListener('pointerup', release);
  knob.addEventListener('pointercancel', release);
  knob.addEventListener('wheel', event => {
    if (disabled()) return;
    event.preventDefault();
    shift(event.deltaY < 0 ? KNOB_NOTCH : -KNOB_NOTCH, KNOB_NOTCH);
  }, { passive: false });
  knob.addEventListener('keydown', event => {
    if (disabled()) return;
    const moves = { ArrowUp: [step, step], ArrowRight: [step, step], ArrowDown: [-step, step], ArrowLeft: [-step, step], PageUp: [1, step], PageDown: [-1, step] };
    if (event.key in moves) shift(...moves[event.key]);
    else if (event.key === 'Home') set('OFF');
    else if (event.key === 'End') set(max);
    else if (event.key === 'Enter') onEnter?.();
    else return;
    event.preventDefault();
  });
  show();
  // value: the setpoint in °C (the minimum while OFF); off: the knob is on OFF. Assigning 'OFF' or a number turns it.
  return { element: knob, get off() { return off; }, get value() { return current; }, set value(v) { set(v); } };
}

/* Duration slider, under the knob: how long a manual setpoint holds. From 0 to 12 h in 15-minute notches (tado° needs
   at least one minute: the first notch is 15 min), then a last stop, "sans limite" (MANUAL). On the way, a marker at
   the start of the programme's next block ("prochain créneau", NEXT_TIME_BLOCK): the thumb snaps to it when it comes
   near, and the keys stop on it. Its time comes from tado°; unknown, or beyond 12 h, it sits between 12 h and the end.
   value: { mode: 'TIMER', seconds } | { mode: 'NEXT_TIME_BLOCK' } | { mode: 'MANUAL' }. */
const SPAN_NOTCH = 15, SPAN_MAX = 720, SPAN_FINITE = 0.84, SPAN_MAGNET = 0.024; // magnet: about ±20 min around the marker
const spanRatio = minutes => minutes / SPAN_MAX * SPAN_FINITE;
const clockTime = ms => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const spanText = minutes => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ' ' + String(minutes % 60).padStart(2, '0') : ''}`);
function createDuration({ nextBlockAt, label }) {
  const slider = node('div', undefined, 'span-slider');
  slider.tabIndex = 0;
  slider.setAttribute('role', 'slider');
  slider.setAttribute('aria-label', label);
  const readout = node('p', '', 'span-readout');
  const track = node('div', undefined, 'span-track');
  const fill = node('div', undefined, 'span-fill');
  const marker = node('div', undefined, 'span-marker');
  const markerLabel = node('span', '', 'span-marker-label');
  marker.append(markerLabel);
  const thumb = node('div', undefined, 'span-thumb');
  track.append(fill, marker, thumb);
  const ticks = node('div', undefined, 'span-ticks');
  for (const [minutes, text] of [[0, '0'], [180, '3 h'], [360, '6 h'], [540, '9 h'], [720, '12 h']]) {
    const tick = node('span', text); tick.style.setProperty('--at', String(spanRatio(minutes))); ticks.append(tick);
  }
  const infinity = node('span', '∞', 'span-infinity'); infinity.style.setProperty('--at', '1'); ticks.append(infinity);
  slider.append(readout, track, ticks);

  // Minutes until the next block, recomputed at each opening: the card can stay on screen a long time.
  let nextMinutes = null;
  const markerRatio = () => (nextMinutes !== null && nextMinutes <= SPAN_MAX ? spanRatio(nextMinutes) : (SPAN_FINITE + 1) / 2);
  let value = { mode: 'NEXT_TIME_BLOCK' };
  const ratioOf = v => (v.mode === 'MANUAL' ? 1 : v.mode === 'NEXT_TIME_BLOCK' ? markerRatio() : spanRatio(v.seconds / 60));
  const show = () => {
    const ratio = ratioOf(value);
    slider.style.setProperty('--value', String(ratio));
    marker.style.setProperty('--at', String(markerRatio()));
    // Near an end, the label is aligned on the marker's inner side so it stays inside the card.
    marker.dataset.side = markerRatio() < 0.25 ? 'start' : markerRatio() > 0.75 ? 'end' : '';
    marker.classList.toggle('active', value.mode === 'NEXT_TIME_BLOCK');
    markerLabel.textContent = 'Prochain créneau' + (nextMinutes !== null ? ' · ' + clockTime(nextBlockAt) : '');
    const text = value.mode === 'MANUAL' ? 'Sans limite, jusqu’à la prochaine commande'
      : value.mode === 'NEXT_TIME_BLOCK' ? 'Jusqu’au prochain créneau' + (nextMinutes !== null ? ` (${clockTime(nextBlockAt)})` : ' du programme')
      : `Pendant ${spanText(value.seconds / 60)} (jusqu’à ${clockTime(Date.now() + value.seconds * 1000)})`;
    readout.textContent = text;
    slider.setAttribute('aria-valuemin', '0'); slider.setAttribute('aria-valuemax', '100');
    slider.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    slider.setAttribute('aria-valuetext', text);
  };
  const timer = minutes => ({ mode: 'TIMER', seconds: Math.min(SPAN_MAX, Math.max(SPAN_NOTCH, minutes)) * 60 });
  const set = v => { value = v; show(); };
  // A position on the track (0–1) to a value: the marker attracts first, then the end stop, then the 15-minute notches.
  const fromRatio = r => {
    if (Math.abs(r - markerRatio()) <= SPAN_MAGNET) return { mode: 'NEXT_TIME_BLOCK' };
    if (r > (SPAN_FINITE + 1) / 2) return { mode: 'MANUAL' };
    return timer(Math.round(Math.min(r, SPAN_FINITE) / SPAN_FINITE * SPAN_MAX / SPAN_NOTCH) * SPAN_NOTCH);
  };
  // Every stop the keys go through, in order: the notches, the marker where it sits, then "sans limite".
  const stops = () => {
    const list = [];
    for (let m = SPAN_NOTCH; m <= SPAN_MAX; m += SPAN_NOTCH) list.push(timer(m));
    list.push({ mode: 'NEXT_TIME_BLOCK' }, { mode: 'MANUAL' });
    return list.sort((a, b) => ratioOf(a) - ratioOf(b) || (a.mode === 'NEXT_TIME_BLOCK' ? -1 : 1));
  };
  const same = (a, b) => a.mode === b.mode && (a.mode !== 'TIMER' || a.seconds === b.seconds);
  const move = by => {
    const list = stops();
    const i = list.findIndex(v => same(v, value));
    set(list[Math.min(list.length - 1, Math.max(0, i + by))]);
  };
  const disabled = () => slider.getAttribute('aria-disabled') === 'true';
  const fromPointer = event => {
    const box = track.getBoundingClientRect();
    set(fromRatio(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))));
  };
  slider.addEventListener('pointerdown', event => {
    if (disabled() || event.button !== 0) return;
    event.preventDefault();
    slider.focus({ preventScroll: true });
    slider.setPointerCapture(event.pointerId);
    slider.classList.add('dragging');
    fromPointer(event);
  });
  slider.addEventListener('pointermove', event => { if (slider.hasPointerCapture(event.pointerId)) fromPointer(event); });
  const release = event => { if (slider.hasPointerCapture(event.pointerId)) slider.releasePointerCapture(event.pointerId); slider.classList.remove('dragging'); };
  slider.addEventListener('pointerup', release);
  slider.addEventListener('pointercancel', release);
  slider.addEventListener('keydown', event => {
    if (disabled()) return;
    const moves = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 };
    if (event.key in moves) move(moves[event.key]);
    else if (event.key === 'Home') set(stops()[0]);
    else if (event.key === 'End') set({ mode: 'MANUAL' });
    else return;
    event.preventDefault();
  });
  const refresh = () => {
    nextMinutes = Number.isFinite(nextBlockAt) && nextBlockAt > Date.now() ? Math.round((nextBlockAt - Date.now()) / 60000) : null;
    show();
  };
  refresh();
  return { element: slider, refresh, get value() { return value; }, reset() { set({ mode: 'NEXT_TIME_BLOCK' }); } };
}

/* Room cards. The front only shows the room's state; a click (or Enter / Space) on a controllable card flips it, and
   the back holds the controls. The card turns back only when the form is validated (a command sent) or cancelled
   (Annuler, Échap). One card is open at a time; the hidden face is inert, so it can be neither focused nor clicked. */
const openCard = () => $('rooms').querySelector('article.room.flipped');
function flipCard(card, open) {
  card.classList.toggle('flipped', open);
  const front = card.querySelector('.front'), back = card.querySelector('.back');
  front.inert = open; back.inert = !open;
  front.setAttribute('aria-expanded', String(open));
  if (open) {
    card.duration?.refresh();
    back.querySelector('.knob, .span-slider, button:not(:disabled)')?.focus({ preventScroll: true });
  }
  else front.focus({ preventScroll: true });
}
function renderRooms() {
  // The tiles have their own grid, so that the home actions below them do not take a tile's row height.
  const tiles = node('div', undefined, 'tiles');
  $('rooms').replaceChildren(tiles);
  for (const room of rooms) {
    const card = node('article', undefined, 'room');
    card.dataset.room = String(room.id);
    paintCard(card, room);
    const inner = node('div', undefined, 'flip');
    const front = node('div', undefined, 'face front');
    front.append(heatIcon(room), node('h2', room.name || 'Pièce ' + room.id), node('span', badgeText(room), 'badge'),
      node('p', numeric(room.current) + ' °C', 'temperature'), node('p', detailsText(room), 'details'));
    if (room.local && room.lowBattery) front.append(node('p', 'Pile faible.', 'battery'));
    if (room.local) {
      front.append(node('p', room.program
        ? 'Programme : ' + (room.program.power === 'OFF' ? 'éteint' : numeric(room.program.celsius) + ' °C')
          + ' jusqu’à ' + (room.program.until === '00:00' ? 'minuit' : room.program.until)
        : 'Pas de copie du programme pour cette pièce.', 'details'));
    }
    inner.append(front);
    card.append(inner);
    if (!room.controllable) {
      front.append(node('p', 'Lecture seule : pièce hors ligne, type non pris en charge ou capacités manquantes.', 'readonly'));
      tiles.append(card); continue;
    }
    card.classList.add('controllable');
    front.tabIndex = 0;
    front.setAttribute('role', 'button');
    front.setAttribute('aria-expanded', 'false');
    front.setAttribute('aria-label', `${room.name || 'Pièce ' + room.id} : régler le chauffage`);
    front.append(node('p', 'Cliquer pour régler', 'flip-hint'));

    const back = node('form', undefined, 'face back');
    back.noValidate = true;
    back.inert = true;
    // The room object follows the live values: the form always starts from the current setpoint.
    const current = () => (room.power === 'OFF' ? 'OFF' : Number.isFinite(room.target) ? room.target : room.scale.min);
    const knob = createKnob({ ...room.scale, value: current(), label: `Consigne de ${room.name || 'la pièce'}`,
      onEnter: () => back.requestSubmit() });
    card.knob = knob;
    const label = node('div', undefined, 'setpoint');
    label.append(node('span', 'Consigne', 'setpoint-title'), knob.element);
    const span = createDuration({ nextBlockAt: room.nextBlockAt, label: `Durée de la consigne de ${room.name || 'la pièce'}` });
    card.duration = span;
    const duration = node('div', undefined, 'duration');
    duration.append(node('span', 'Durée', 'setpoint-title'), span.element);
    // Locally, the bridge applies the room's own tado° duration setting: no choice to offer.
    duration.hidden = !!room.local;
    const buttons = node('div', undefined, 'buttons');
    // Switching off is the knob's OFF notch, validated with Appliquer: no separate button.
    const actions = [['Appliquer', 'set', null]];
    if (!room.local) actions.push(['Programme', 'resume', null]);
    else if (room.resume) actions.push([room.program ? 'Programme' : 'Automatique', 'resume', null]);
    // Validating: the command is sent, and only once it is acknowledged does the card turn back.
    const send = (action, power) => run(async () => {
      if (action === 'set') power = knob.off ? 'OFF' : 'ON';
      const result = await call('command', activeHome.id, activeHome.generation, room.id,
        { action, power, temperature: knob.value, mode: span.value.mode, seconds: span.value.seconds });
      if (result.cancelled) { say('Commande annulée.'); return; }
      say('Commande envoyée. Actualisez pour vérifier son application.');
      // Deliberately separate command acknowledgement from a potentially failing read: no new reading here (quota),
      // the card shows what the acknowledged command changed.
      if (acknowledged(room, action, power, knob.value)) showState(card, room);
      flipCard(card, false);
    });
    for (const [title, action, power] of actions) {
      const button = node('button', title, title === 'Appliquer' ? 'primary' : undefined);
      // Appliquer is the form's submit (Enter on the knob); the others send their own command.
      button.type = title === 'Appliquer' ? 'submit' : 'button';
      if (button.type === 'button') button.addEventListener('click', () => send(action, power));
      // Programme is split: three quarters resume the programme, the last quarter only shows it (read-only).
      if (action === 'resume' && canShowSchedule(room)) {
        const split = node('div', undefined, 'split');
        const view = node('button', undefined, 'split-view');
        view.type = 'button';
        view.append(homeIcon(['M4 6h16v14H4z', 'M4 10h16', 'M8 3v5', 'M16 3v5', 'M8 14h3', 'M8 17h6']));
        view.setAttribute('aria-label', `Voir le programme de ${room.name || 'la pièce'}`);
        view.title = room.local ? 'Voir le programme copié (lecture seule, sans requête)'
          : 'Voir le programme tado° (lecture seule)';
        view.addEventListener('click', () => run(() => showSchedule(room)));
        split.append(button, view);
        buttons.append(split);
        continue;
      }
      buttons.append(button);
    }
    back.addEventListener('submit', event => { event.preventDefault(); send('set'); });
    // Cancelling: nothing is sent, the form gets back the room's values.
    const cancel = () => { knob.value = current(); span.reset(); flipCard(card, false); };
    const close = node('button', 'Annuler', 'cancel');
    close.type = 'button';
    close.dataset.free = 'true';
    close.addEventListener('click', cancel);
    back.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } });
    back.append(node('h2', room.name || 'Pièce ' + room.id), label, duration, buttons, close);
    inner.append(back);

    const open = () => {
      if (card.classList.contains('flipped')) return;
      const other = openCard();
      if (other) other.querySelector('.back button.cancel').click();
      flipCard(card, true);
    };
    front.addEventListener('click', open);
    front.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    });
    tiles.append(card);
  }
  if (!localMode && rooms.some(r => r.controllable)) $('rooms').append(homeBar());
  if (!$('devices').hidden) renderDevices();
  lock();
}

/* Devices tab: the devices of each room, from the last reading (no request of its own). A classic home lists them
   with its zones: type, serial, role, connection, battery, firmware. In local mode, the room map stored with the
   pairing gives the serials, and the bridge says which ones it exposes over HomeKit. tado° X readings give none. */
const DEVICE_TYPES = {
  VA01: 'Tête thermostatique', VA02: 'Tête thermostatique', VA04: 'Tête thermostatique',
  RU01: 'Thermostat d’ambiance', RU02: 'Thermostat d’ambiance', RU04: 'Thermostat d’ambiance',
  SU02: 'Capteur de température', BU01: 'Boîtier de commande', BR02: 'Récepteur sans fil', BP02: 'Boîtier de commande',
  WR01: 'Contrôle de climatisation', WR02: 'Contrôle de climatisation',
  IB01: 'Bridge internet', GW01: 'Bridge internet', GW02: 'Bridge internet', GW03: 'Bridge internet',
};
const deviceType = code => (code ? DEVICE_TYPES[code] ?? 'Appareil tado°' : 'Appareil tado°');
function deviceRow(device, room) {
  const row = node('li', undefined, 'device');
  const head = node('div', undefined, 'device-head');
  // First line: the device's name; second line: its reference, with the blink button.
  head.append(node('strong', deviceType(device.type)));
  const ref = node('div', undefined, 'device-ref');
  ref.append(node('span', [device.type, device.serial].filter(Boolean).join(' · '), 'device-serial'));
  const tags = node('div', undefined, 'device-tags');
  const tag = (text, kind) => tags.append(node('span', text, 'device-tag' + (kind ? ' ' + kind : '')));
  if (device.leader) tag('Principal', 'lead');
  if (device.ui && !device.leader) tag('Affichage');
  if (room.local) {
    tag(device.homekit ? 'Joignable en HomeKit' : 'Non exposé en HomeKit', device.homekit ? 'ok' : 'muted');
    if (device.leader && room.lowBattery) tag('Pile faible', 'warn');
  } else {
    if (device.connected === true) tag('En ligne', 'ok');
    else if (device.connected === false) tag('Hors ligne' + (device.lastSeen ? ' depuis ' + new Date(device.lastSeen).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : ''), 'warn');
    if (device.battery === 'LOW') tag('Pile faible', 'warn');
    else if (device.battery === 'NORMAL') tag('Pile OK', 'ok');
    if (device.childLock === true) tag('Verrouillage enfant');
    if (device.mounted && device.mounted !== 'CALIBRATED') tag('Non calibré', 'warn');
    if (device.firmware) tag('Firmware ' + device.firmware, 'muted');
  }
  row.append(head, ref, tags);
  // Blink: makes the device show itself (LED or screen), to find it in the room. Cloud only, when tado° allows it.
  if (!room.local && device.identify) {
    const blink = node('button', undefined, 'device-blink');
    blink.type = 'button';
    blink.append(homeIcon(['M12 3v2', 'M12 19v2', 'M4.2 4.2l1.4 1.4', 'M18.4 18.4l1.4 1.4', 'M3 12h2', 'M19 12h2', 'M4.2 19.8l1.4-1.4', 'M18.4 5.6l1.4-1.4', 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8']),
      node('span', 'Faire clignoter'));
    blink.title = `Faire clignoter ${deviceType(device.type).toLowerCase()} ${device.serial} pour le repérer`;
    blink.addEventListener('click', () => run(async () => {
      await call('identify', activeHome.id, activeHome.generation, device.serial);
      say(`${deviceType(device.type)} ${device.serial} (${room.name || 'pièce ' + room.id}) clignote quelques secondes.`);
      blink.classList.add('blinking');
      setTimeout(() => blink.classList.remove('blinking'), 6000);
    }));
    ref.append(blink);
  }
  return row;
}
function renderDevices() {
  const section = $('devices');
  section.replaceChildren();
  if (!activeHome) return;
  const listed = rooms.filter(r => Array.isArray(r.devices));
  if (!listed.length) {
    section.append(node('p', rooms.length
      ? 'tado° ne donne pas la liste des appareils de cette maison avec la lecture des pièces (tado° X).'
      : 'Aucune pièce lue pour l’instant.', 'devices-empty'));
    return;
  }
  const tiles = node('div', undefined, 'tiles');
  section.append(tiles);
  for (const room of listed) {
    const block = node('article', undefined, 'device-room');
    const title = node('h2', room.name || 'Pièce ' + room.id);
    title.append(node('span', `${room.devices.length} appareil${room.devices.length > 1 ? 's' : ''}`, 'device-count'));
    const list = node('ul', undefined, 'device-list');
    // The leader first, then by type and serial.
    for (const device of [...room.devices].sort((a, b) => Number(b.leader) - Number(a.leader) || String(a.type).localeCompare(String(b.type)) || a.serial.localeCompare(b.serial))) {
      list.append(deviceRow(device, room));
    }
    if (!room.devices.length) list.append(node('li', 'Aucun appareil dans cette pièce.', 'device-none'));
    block.append(title, list);
    tiles.append(block);
  }
  const source = localMode ? 'Carte des appareils enregistrée lors de l’appairage du bridge.' : 'Liste tirée de la dernière lecture des pièces : « Actualiser » la met à jour.';
  section.append(node('p', source, 'devices-note'));
}

/* Home-wide actions, under the cards (cloud mode only: presence and the grouped commands are tado° services).
   Four buttons side by side: away / back home, Programme, Boost and OFF. Each is one request, confirmed natively.
   The presence button follows the last reading (and what an acknowledged action changed): the home is away when its
   rooms say so (classic homes; unknown on tado° X until an action). */
/* Read-only programme viewer: the timetable of a heating room, one 24-hour band per day type. In cloud mode it is read
   from tado° (two requests, then kept five minutes); in local mode it is the copy made for the autopilot. */
const SCHEDULE_DAYS = { MONDAY_TO_SUNDAY: 'Tous les jours', MONDAY_TO_FRIDAY: 'Lundi à vendredi', MONDAY: 'Lundi',
  TUESDAY: 'Mardi', WEDNESDAY: 'Mercredi', THURSDAY: 'Jeudi', FRIDAY: 'Vendredi', SATURDAY: 'Samedi', SUNDAY: 'Dimanche' };
const SCHEDULE_TYPES = { 0: 'Même programme tous les jours', 1: 'Semaine, samedi et dimanche', 2: 'Un programme par jour' };
const WEEK = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const dayMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
function canShowSchedule(room) {
  if (room.local) return !!room.program;
  return activeHome?.generation === 'CLASSIC' && room.type === 'HEATING';
}
// Day and minute now at the home (its time zone when known), to mark the block in force.
function scheduleNow(timeZone) {
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timeZone || undefined, weekday: 'short',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(p => [p.type, p.value]));
  } catch { return scheduleNow(null); }
  const day = WEEK[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday)];
  return { day, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}
function todayType(timetable, day) {
  if (timetable === 0) return 'MONDAY_TO_SUNDAY';
  if (timetable === 2) return day;
  return day === 'SATURDAY' || day === 'SUNDAY' ? day : 'MONDAY_TO_FRIDAY';
}
async function showSchedule(room) {
  say('Lecture du programme…');
  const schedule = await call('schedule', activeHome.id, activeHome.generation, room.id);
  say('');
  const now = scheduleNow(schedule.timeZone);
  const today = todayType(schedule.timetable, now.day);
  $('schedule-title').textContent = 'Programme · ' + (room.name || 'Pièce ' + room.id);
  $('schedule-meta').textContent = SCHEDULE_TYPES[schedule.timetable] ?? '';
  const days = [...new Set(schedule.blocks.map(b => b.dayType))]
    .sort((a, b) => Object.keys(SCHEDULE_DAYS).indexOf(a) - Object.keys(SCHEDULE_DAYS).indexOf(b));
  $('schedule-days').replaceChildren(...days.map(dayType => {
    const blocks = schedule.blocks.filter(b => b.dayType === dayType).sort((a, b) => dayMinutes(a.start) - dayMinutes(b.start));
    const day = node('section', undefined, 'sched-day');
    if (dayType === today) day.classList.add('today');
    const title = node('h3', SCHEDULE_DAYS[dayType] ?? dayType);
    if (dayType === today) title.append(node('span', 'aujourd’hui', 'sched-today'));
    // 24-hour band: one segment per block, its width the block's share of the day, its colour its temperature.
    const band = node('div', undefined, 'sched-band');
    band.setAttribute('aria-hidden', 'true');
    const list = node('ul', undefined, 'sched-list');
    for (const b of blocks) {
      const end = b.end === '00:00' ? 1440 : dayMinutes(b.end);
      const current = dayType === today && dayMinutes(b.start) <= now.minute && now.minute < end;
      const segment = node('span', undefined, 'sched-seg' + (b.power === 'OFF' ? ' off' : ''));
      segment.style.setProperty('--grow', String(end - dayMinutes(b.start)));
      const tone = b.power === 'OFF' ? null : toneOf(b.celsius);
      if (tone) segment.style.setProperty('--seg-tone', `rgb(${tone})`);
      if (current) segment.classList.add('now');
      band.append(segment);
      const item = node('li', undefined, current ? 'now' : undefined);
      const swatch = node('span', undefined, 'sched-swatch' + (b.power === 'OFF' ? ' off' : ''));
      if (tone) swatch.style.setProperty('--seg-tone', `rgb(${tone})`);
      item.append(swatch, node('span', `${b.start} – ${b.end === '00:00' ? '24:00' : b.end}`, 'sched-time'),
        node('strong', b.power === 'OFF' ? 'Éteint' : `${numeric(b.celsius)} °C`));
      if (current) item.append(node('span', 'en cours', 'sched-now'));
      list.append(item);
    }
    const scale = node('div', undefined, 'sched-scale');
    scale.setAttribute('aria-hidden', 'true');
    for (const hour of ['0 h', '6 h', '12 h', '18 h', '24 h']) scale.append(node('span', hour));
    day.append(title, band, scale, list);
    return day;
  }));
  const when = new Date(schedule.readAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  $('schedule-note').textContent = schedule.source === 'copy'
    ? `Copie du programme faite le ${when} pour le mode local. Lecture seule : modifiez-le dans l’application tado°.`
    : `Lu chez tado° le ${when}. Lecture seule : modifiez-le dans l’application tado°.`;
  $('schedule').showModal();
}

function homeIcon(paths) {
  const svg = svgNode('svg', { viewBox: '0 0 24 24', class: 'home-icon', 'aria-hidden': 'true' });
  for (const d of paths) svg.append(svgNode('path', { d }));
  return svg;
}
function homeBar() {
  const bar = node('div', undefined, 'home-actions');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Toute la maison');
  const away = rooms.some(r => r.away === true);
  const presence = node('button', undefined, 'home-presence');
  presence.type = 'button';
  presence.setAttribute('aria-pressed', String(away));
  presence.append(homeIcon(away ? ['M3 11 12 4l9 7', 'M5 10v10h14V10', 'M10 20v-6h4v6']
    : ['M3 11 12 4l9 7', 'M5 10v10h8', 'M15 16h7', 'M19 13l3 3-3 3']),
  node('span', away ? 'Retour à la maison' : 'Passer en mode absent'));
  presence.title = away ? 'La maison est en mode absent' : 'Toutes les pièces passent sur leur réglage « absent »';
  presence.addEventListener('click', () => homeAction(away ? 'home' : 'away'));

  // Two buttons: "OFF" switches every room off, "Programme" puts every room back on its programme.
  const off = node('button', undefined, 'home-off');
  off.type = 'button';
  off.append(homeIcon(['M12 3v9', 'M6.3 7.5a8 8 0 1 0 11.4 0']), node('span', 'OFF'));
  off.title = 'Éteindre toutes les pièces';
  off.addEventListener('click', () => homeAction('off'));
  const programme = node('button', undefined, 'home-programme');
  programme.type = 'button';
  programme.append(homeIcon(['M4 6h16v14H4z', 'M4 10h16', 'M8 3v5', 'M16 3v5']), node('span', 'Programme'));
  programme.title = 'Remettre toutes les pièces sur leur programme';
  programme.addEventListener('click', () => homeAction('resume'));

  const boost = node('button', undefined, 'home-boost');
  boost.type = 'button';
  boost.append(homeIcon(['M13 2 4 14h7l-1 8 9-12h-7z']), node('span', 'Boost'), node('small', '30 min · max'));
  boost.title = 'Toutes les pièces à leur maximum pendant 30 minutes';
  boost.addEventListener('click', () => homeAction('boost'));
  bar.append(presence, programme, boost, off);
  return bar;
}
/* After a home action, the page shows at once what the acknowledged action changes, then reads the rooms again a few
   seconds later: a home action changes every room in ways the page cannot know (the away setpoints, what each
   programme applies), and only tado° can say. That reading costs what « Actualiser » costs. */
const HOME_ACTION_SETTLE_MS = 3000;
function homeAction(kind) {
  return run(async () => {
    const result = await call('homeAction', activeHome.id, activeHome.generation, kind);
    if (result.cancelled) { say('Commande annulée.'); return; }
    if (kind === 'away' || kind === 'home') {
      knownAway.set(activeHome.id, kind === 'away');
      for (const room of rooms) {
        if (room.controllable) expectCloud(room, false, false, { power: room.power, target: room.target });
        room.away = kind === 'away';
      }
    }
    for (const { id, celsius } of result.rooms ?? []) {
      const room = rooms.find(r => r.id === id);
      if (!room) continue;
      room.until = kind === 'boost' ? Date.now() + 30 * 60000 : null;
      acknowledged(room, kind === 'resume' ? 'resume' : 'set', kind === 'off' ? 'OFF' : 'ON', celsius ?? room.scale?.max);
    }
    for (const room of rooms) {
      const card = $('rooms').querySelector(`article[data-room="${room.id}"]`);
      if (!card) continue;
      showState(card, room);
      if (card.knob && !card.classList.contains('flipped')) {
        if (room.power === 'OFF') card.knob.value = 'OFF';
        else if (Number.isFinite(room.target)) card.knob.value = room.target;
      }
    }
    $('rooms').querySelector('.home-actions')?.replaceWith(homeBar());
    say('Commande envoyée. Lecture de l’état appliqué par tado°…');
    await new Promise(resolve => setTimeout(resolve, HOME_ACTION_SETTLE_MS));
    // An open card keeps its form: the reading would rebuild it.
    if (openCard()) { say('Commande envoyée. Actualisez pour voir l’état appliqué.'); return; }
    await refresh();
    say('Commande envoyée ; état relu chez tado° à ' + clockTime(Date.now()) + '.');
  });
}
const METHOD_KEY = 'tadomngr.loginMethod';
const loginMethod = () => {
  const value = document.querySelector('input[name="method"]:checked')?.value;
  return ['web', 'local'].includes(value) ? value : 'device';
};
// Only the choice of method is remembered; never a token or an account detail.
if (['web', 'local'].includes(localStorage.getItem(METHOD_KEY))) {
  document.querySelector(`input[name="method"][value="${localStorage.getItem(METHOD_KEY)}"]`).checked = true;
}
document.querySelectorAll('input[name="method"]').forEach(input =>
  input.addEventListener('change', () => localStorage.setItem(METHOD_KEY, loginMethod())));

async function deviceLogin() {
  say('Demande d’un code à tado°…');
  const info = await call('deviceStart');
  $('device-code').textContent = info.userCode;
  $('device-url').textContent = info.verificationUri.replace(/^https:\/\//, '');
  $('device-expiry').textContent = 'Le code expire dans ' + Math.round(info.expiresIn / 60) + ' min.';
  $('device-panel').hidden = false; $('login-method').hidden = true;
  say('En attente de votre validation sur tado°…');
  try { return await call('deviceWait', $('remember').checked); }
  finally { $('device-panel').hidden = true; $('login-method').hidden = false; }
}
function connected(session) {
  localMode = session.method === 'local';
  autopilotOpened = false;
  $('auth-method').textContent = localMode ? (session.outage ? 'Local (HomeKit) · relais coupure' : 'Local (HomeKit)')
    : session.method === 'web' ? 'Connexion web (déconseillée)' : 'Code d’appareil';
  $('refresh-cost').hidden = localMode;
  $('ap-enabled-label').hidden = !localMode;
  void loadAutopilot();
  void updateBanner();
  $('login').hidden = true; $('logout').hidden = false; $('welcome').hidden = true;
}
$('login').addEventListener('click', () => run(async () => {
  if (loginMethod() === 'local') { await openLocal(); return; }
  let session;
  if (loginMethod() === 'device') session = await deviceLogin();
  else { say('Connectez-vous dans la fenêtre tado°…'); session = await call('login', $('remember').checked); }
  connected(session);
  await loadHomes();
}));

/* Local (HomeKit) mode: pairing, then the same room view. The bridge's address and keys stay in the
   main process; this page only sees an opaque bridge id and display names. */
let bridges = [];
/* The bridge set-up block lives on the login screen (local login) and, in cloud mode, in the local-mode panel. */
function mountLocal(inCloud) {
  const target = inCloud ? $('ap-bridge-slot') : $('local-panel-home');
  if ($('local-panel').parentElement !== target) target.append($('local-panel'));
  $('local-close').hidden = inCloud;
  // In cloud mode the room names come with the pairing, from the session already open.
  $('local-names-hint').hidden = inCloud;
  $('local-start').textContent = inCloud ? 'Passer en mode local maintenant' : 'Utiliser le mode local';
  $('local-start').title = inCloud ? 'Déconnecte la session tado° et pilote le bridge en HomeKit' : '';
}
async function openLocal() {
  mountLocal(false);
  $('login-method').hidden = true;
  renderLocal(await call('localStatus'));
  say('');
}
// Refreshes the bridge block where it is shown.
async function refreshLocal() {
  if ($('local-panel').parentElement === $('ap-bridge-slot')) { await loadAutopilot(); await updateCopy(); }
  else await openLocal();
}
function renderLocal(status) {
  $('local-panel').hidden = false;
  $('local-pair').hidden = status.paired; $('local-ready').hidden = !status.paired;
  let text;
  if (status.problem) text = messages[status.problem] || 'Appairage enregistré inutilisable.';
  else if (!status.available) text = messages.LOCAL_STORAGE_UNAVAILABLE;
  else if (!status.paired) text = 'Aucun bridge appairé. Recherchez-le, puis saisissez son code HomeKit.';
  else {
    const rooms = status.homes.reduce((n, h) => n + h.rooms, 0);
    text = `Bridge appairé : ${status.bridge}. `
      + (status.mappedAt ? `${rooms} pièce${rooms > 1 ? 's' : ''} connue${rooms > 1 ? 's' : ''} depuis tado° (relevé du `
        + new Date(status.mappedAt).toLocaleString('fr-FR') + ').'
        : 'Noms des pièces inconnus : connectez-vous une fois à tado° pour les récupérer.');
  }
  if (status.problem) { $('local-pair').hidden = true; $('local-ready').hidden = false; $('local-start').hidden = true; }
  else $('local-start').hidden = false;
  $('local-state').textContent = text;
}
function closeLocal() { $('local-panel').hidden = true; $('login-method').hidden = false; }
$('local-close').addEventListener('click', closeLocal);
$('local-discover').addEventListener('click', () => run(async () => {
  say('Recherche des accessoires HomeKit sur le réseau local (quelques secondes)…');
  bridges = await call('localDiscover');
  $('local-bridges').replaceChildren(...bridges.map(b => {
    const option = node('option', `${b.name || b.id}${b.model ? ' · ' + b.model : ''}${b.availableToPair ? '' : ' (déjà appairé)'}`);
    option.value = b.id;
    return option;
  }));
  say(bridges.length ? '' : 'Aucun accessoire HomeKit trouvé. Essayez l’adresse manuelle.');
}));
$('local-do-pair').addEventListener('click', () => run(async () => {
  if (!$('local-pin').reportValidity()) return;
  const manual = $('local-manual').open && $('local-address').value.trim();
  const target = manual ? { address: $('local-address').value.trim(), port: $('local-port').valueAsNumber }
    : $('local-bridges').value;
  if (!target) { say('Choisissez un bridge ou saisissez son adresse.', true); return; }
  say('Appairage en cours…');
  const result = await call('localPair', target, $('local-pin').value);
  $('local-pin').value = '';
  if (result.cancelled) { say('Appairage annulé.'); return; }
  await refreshLocal();
  say(localMode || $('local-panel').parentElement !== $('ap-bridge-slot') ? 'Bridge appairé.'
    : 'Bridge appairé. Copiez maintenant les programmes, puis activez le relais si vous le souhaitez.');
}));
$('local-start').addEventListener('click', () => run(async () => {
  say('Connexion au bridge…');
  const fromLogin = $('local-panel').parentElement !== $('ap-bridge-slot');
  connected(await call('localStart'));
  if (fromLogin) closeLocal();
  await loadHomes();
}));
$('local-forget').addEventListener('click', () => run(async () => {
  const result = await call('localForget');
  if (result.cancelled) return;
  await refreshLocal();
  say(result.removedOnBridge ? 'Appairage supprimé, le bridge est libéré.'
    : 'Appairage oublié par Tado° Manager, mais le bridge n’a pas pu être prévenu : réinitialisez-le pour le libérer.', !result.removedOnBridge);
}));
// Cancelling clears the pending session in the main process; the waiting login then ends as cancelled.
$('device-cancel').addEventListener('click', () => { void window.tado.logout(); });
function signedOut() {
  mountLocal(false); $('local-panel').hidden = true;
  homes = []; rooms = []; activeHome = null; resetHistory(); showView(false); $('auth-method').textContent = '';
  showLive(null);
  localMode = false; $('refresh-cost').hidden = false; $('autopilot').hidden = true;
  $('reconcile').hidden = true; void updateBanner();
  $('login').hidden = false; $('logout').hidden = true; $('welcome').hidden = false;
  $('toolbar').hidden = true; $('statusbar').hidden = true; $('quota').hidden = true; $('retry-homes').hidden = true; $('rooms').replaceChildren();
}
// Always usable (data-free): it is the way out of an operation that does not end.
$('logout').addEventListener('click', async () => {
  epoch++;
  busy = true; lock();
  const at = epoch;
  try {
    await call('logout');
    signedOut(); say('Session locale effacée.');
  } catch (error) {
    if (at === epoch) say(messages[error.message] || 'Déconnexion impossible. Fermez puis relancez Tado° Manager.', true);
  } finally { if (at === epoch) { busy = false; lock(); } }
});
$('homes').addEventListener('change', () => run(async () => {
  activeHome = homes.find(home => home.id === Number($('homes').value)) ?? null;
  $('rooms').replaceChildren(); resetHistory();
  $('generation').textContent = activeHome?.generation === 'LINE_X' ? 'tado° X' : 'Classique';
  await refresh();
  if (!$('history').hidden) await loadHistory();
}));
$('refresh').addEventListener('click', () => run(async () => {
  if ($('history').hidden) await refresh();
  else { resetHistory(); await loadHistory(); }
}));

/* Local autopilot panel. Nothing here decides anything: the main process runs the autopilot and keeps
   its settings; this only shows them, the journal, and sends a closed set of setting changes. */
const REASON_NAMES = { programme: 'programme', absence: 'absence', fenetre: 'fenêtre ouverte', 'hors-gel': 'hors-gel', manuel: 'à la main' };
// One line that says who drives the heating right now, shown on the panel's title.
function autopilotState(state) {
  const { settings } = state;
  if (state.outage) return ['local', state.driving ? 'Coupure internet · Tado° Manager pilote' : 'Coupure internet · pilotage arrêté'];
  if (localMode) return ['local', state.driving ? 'Mode local · pilotage automatique' : 'Mode local · pilotage à la main'];
  return settings.failover ? ['cloud', 'Cloud tado° · relais prêt'] : ['', 'Cloud tado° · relais désactivé'];
}
function journalLine(e) {
  const item = node('li');
  const at = new Date(e.at);
  const time = node('time', at.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
  time.dateTime = at.toISOString();
  item.append(time, node('span', `${e.name || 'Pièce ' + e.room} → `
    + (e.power === 'OFF' ? 'éteint' : Number.isFinite(e.celsius) ? numeric(e.celsius) + ' °C' : 'automatique')
    + ` · ${REASON_NAMES[e.reason] ?? e.reason}` + (e.ok ? '' : ` · échec : ${messages[e.error] || e.error}`)));
  if (!e.ok) item.className = 'failed';
  return item;
}
// State of the local mode, on the panel's title and in the status bar (null: not offered for this home).
function showLocalState(tone, label) {
  for (const id of ['ap-state', 'sb-local']) {
    const pill = $(id);
    pill.hidden = tone === null;
    pill.textContent = label ?? '';
    if (tone) pill.dataset.tone = tone; else delete pill.dataset.tone;
  }
  $('sb-local').title = tone === null ? '' : 'Mode local (HomeKit) : ' + label;
}
let autopilotOpened = false;
function renderAutopilot(state) {
  const { settings } = state;
  $('ap-failover').checked = settings.failover;
  $('ap-enabled').checked = settings.enabled;
  $('ap-away').checked = settings.away; $('ap-window').checked = settings.openWindow;
  if (document.activeElement !== $('ap-away-celsius')) $('ap-away-celsius').value = String(settings.awayCelsius);
  // Away and open window apply whenever the autopilot may drive: chosen local mode or a cut with relay on.
  const usable = localMode ? settings.enabled || state.driving : settings.failover;
  for (const id of ['ap-away', 'ap-away-celsius', 'ap-window']) $(id).dataset.blocked = String(!usable);
  $('ap-rules-hint').textContent = localMode
    ? (usable ? 'Une commande faite à la main reste en place jusqu’au créneau suivant. Hors-gel toujours actif : une pièce éteinte sous 5 °C est chauffée à 7 °C.'
      : 'Cochez « Appliquer les programmes… » pour que l’absence et la fenêtre ouverte s’appliquent.')
    : (usable ? 'Ces règles s’appliquent pendant une coupure, avec les programmes copiés. Hors-gel toujours actif.'
      : 'Activez le relais pour que ces règles servent pendant une coupure.');
  showLocalState(...autopilotState(state));
  // Open by default where it matters (local mode, cut); the user's own choice is kept afterwards.
  if (!autopilotOpened) { $('autopilot').open = localMode || !!state.outage; autopilotOpened = true; }
  const time = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  $('ap-status').textContent = [
    state.running ? (state.lastRun ? `Dernier passage à ${time(state.lastRun)}` : 'Premier passage en cours') : 'Pilotage local à l’arrêt (mode cloud)',
    state.error ? `erreur : ${messages[state.error] || state.error}` : '',
    state.windows?.length ? `${state.windows.length} fenêtre${state.windows.length > 1 ? 's' : ''} ouverte${state.windows.length > 1 ? 's' : ''} détectée${state.windows.length > 1 ? 's' : ''}` : '',
    state.journal?.length ? `${state.journal.length} action${state.journal.length > 1 ? 's' : ''} récente${state.journal.length > 1 ? 's' : ''}` : '',
  ].filter(Boolean).join(' · ');
  $('ap-journal').replaceChildren(...(state.journal ?? []).map(journalLine));
  if (!state.journal?.length) $('ap-journal').append(node('li', 'Aucune action locale pour l’instant.', 'empty'));
  lock();
}
async function loadAutopilot() {
  // Local mode: driving settings and activity. Cloud mode, classic home: the whole local-mode set-up
  // (bridge pairing, programme copy, relay), the settings only once a bridge is paired.
  const show = localMode || activeHome?.generation === 'CLASSIC';
  $('autopilot').hidden = !show;
  if (!show) { showLocalState(null); return; }
  let paired = localMode;
  $('ap-bridge').hidden = localMode;
  if (!localMode) {
    mountLocal(true);
    try {
      const status = await call('localStatus');
      renderLocal(status);
      paired = status.paired && !status.problem;
    } catch { paired = false; }
  }
  for (const id of ['ap-relay', 'ap-startup', 'ap-rules', 'ap-activity']) $(id).hidden = !paired;
  if (!paired) {
    showLocalState('', 'Aucun bridge appairé');
    lock();
    return;
  }
  try { renderAutopilot(await call('autopilot')); } catch { /* informative only */ }
  try { $('ap-autostart').checked = (await call('background')).autostart; } catch { /* informative only */ }
}
function setAutopilot(patch) {
  run(async () => {
    const state = await call('autopilotSet', patch);
    if (state.cancelled) say('Pilotage automatique non activé.');
    renderAutopilot({ ...state, journal: (await call('autopilot')).journal });
  });
}
$('ap-enabled').addEventListener('change', () => setAutopilot({ enabled: $('ap-enabled').checked }));
$('ap-autostart').addEventListener('change', () => run(async () => {
  const { autostart } = await call('backgroundSet', $('ap-autostart').checked);
  $('ap-autostart').checked = autostart;
  say(autostart ? 'Tado° Manager démarrera en arrière-plan à l’ouverture de session (icône dans la barre).' : 'Démarrage automatique désactivé.');
}));
$('ap-failover').addEventListener('change', () => setAutopilot({ failover: $('ap-failover').checked }));
$('ap-away').addEventListener('change', () => setAutopilot({ away: $('ap-away').checked }));
$('ap-window').addEventListener('change', () => setAutopilot({ openWindow: $('ap-window').checked }));
$('ap-away-celsius').addEventListener('change', () => {
  if ($('ap-away-celsius').reportValidity()) setAutopilot({ awayCelsius: $('ap-away-celsius').valueAsNumber });
});
// In local mode nothing costs quota: the room view and the journal follow the autopilot every minute.
setInterval(() => {
  if (!localMode || busy || !activeHome) return;
  void loadAutopilot();
  // Never redraw the cards under a setpoint being typed.
  if ($('history').hidden && !$('rooms').contains(document.activeElement) && !openCard()) run(refresh);
}, 60000);

/* Internet cut and return. The main process switches modes; this page follows its notices. */
async function updateBanner() {
  let state = null;
  try { state = await call('connectivity'); } catch { /* informative only */ }
  const banner = $('outage-banner');
  banner.textContent = state?.outage
      ? 'Internet coupé depuis ' + new Date(state.outage.since).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
        + ' : Tado° Manager pilote le chauffage en local. Le cloud reprendra la main au retour de la connexion.'
      : '';
  banner.hidden = !banner.textContent;
}
window.tado.onEvent(type => {
  if (type === 'live') { void pullLive(); return; }
  if (type === 'outage') {
    run(async () => {
      connected({ method: 'local', outage: true });
      await loadHomes();
      say('Internet coupé : passage en mode local.', true);
    });
  } else if (type === 'online') {
    run(async () => {
      const session = await call('status');
      delete $('outage-banner').dataset.login;
      connected(session);
      await loadHomes();
      say('Internet est revenu : mode cloud rétabli.');
    });
  } else if (type === 'online-login') {
    // Tado° Manager drove the heating without a tado° session: back on the cloud, signing in shows the reconciliation.
    signedOut();
    say('Internet est revenu : le cloud tado° reprend la main. Connectez-vous pour réconcilier les changements faits hors ligne.');
  }
});

/* Reconciliation: what Tado° Manager changed locally while the cloud was out of reach, room by room. The cloud is the
   reference: for each room, either give it back to the tado° programme (a confirmed cloud command), or leave it. */
let reconcileItems = [];
async function loadReconcile() {
  let data;
  try { data = await call('reconcile'); } catch { return; }
  reconcileItems = data.rooms ?? [];
  $('reconcile').hidden = !reconcileItems.length;
  if (!reconcileItems.length) return;
  const when = t => new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  $('reconcile-intro').textContent = (data.cause === 'outage' ? 'Pendant la coupure internet' : 'Pendant le mode local')
    + ` (du ${when(data.since)}${data.until ? ' au ' + when(data.until) : ''}), Tado° Manager a modifié ${reconcileItems.length} pièce${reconcileItems.length > 1 ? 's' : ''}. `
    + 'Le cloud tado° est de nouveau la référence. Pour chaque pièce, rendez la main au programme tado° '
    + '(une commande, avec confirmation) ou gardez la consigne actuelle : tado° la remplacera de toute façon au créneau suivant.';
  $('reconcile-rooms').replaceChildren(...reconcileItems.map(item => {
    const li = node('li');
    const last = item.last;
    const choices = node('div', '', 'choices');
    li.append(node('span', item.name || 'Pièce ' + item.room, 'rec-room'),
      node('span', 'Dernière consigne locale : '
        + (last.power === 'OFF' ? 'éteint' : Number.isFinite(last.celsius) ? numeric(last.celsius) + ' °C' : 'automatique')
        + ` (${REASON_NAMES[last.reason] ?? last.reason}, ${when(last.at)}) · ${item.count} changement${item.count > 1 ? 's' : ''}`
        + (item.failed ? ` dont ${item.failed} non confirmé${item.failed > 1 ? 's' : ''}` : ''), 'rec-detail'), choices);
    const cloudRoom = activeHome && item.home === activeHome.id ? rooms.find(r => r.id === item.room && r.controllable) : null;
    const done = text => { li.className = 'done'; choices.replaceChildren(node('span', text)); finish(); };
    if (cloudRoom) {
      const back = node('button', 'Rendre la main au programme tado°', 'primary');
      back.addEventListener('click', () => run(async () => {
        const result = await call('command', activeHome.id, activeHome.generation, item.room, { action: 'resume' });
        if (!result.cancelled) done('Programme tado° rétabli');
      }));
      choices.append(back);
    } else choices.append(node('span', 'Pièce absente de la maison affichée', 'hint'));
    const keep = node('button', 'Laisser tel quel');
    keep.addEventListener('click', () => done('Laissé tel quel'));
    choices.append(keep);
    return li;
  }));
  lock();
}
function finish() {
  if ([...$('reconcile-rooms').children].every(li => li.className === 'done')) {
    run(async () => { await call('reconcileDone'); $('reconcile').hidden = true; say('Réconciliation terminée.'); });
  }
}
$('reconcile-done').addEventListener('click', () => run(async () => {
  await call('reconcileDone'); $('reconcile').hidden = true; say('Réconciliation terminée.');
}));

/* Theme: system, light or dark, kept by the main process. Usable at any time, even during an operation. The page
   itself follows prefers-color-scheme, which the main process sets from this choice. */
const THEMES = { system: 'Système', light: 'Clair', dark: 'Sombre' };
const NEXT_THEME = { system: 'light', light: 'dark', dark: 'system' };
function showTheme(theme) {
  if (!THEMES[theme]) theme = 'system';
  const button = $('theme');
  button.dataset.theme = theme;
  const label = `Thème : ${THEMES[theme]}. Passer à ${THEMES[NEXT_THEME[theme]]}`;
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
}
showTheme('system');
(async () => {
  try { showTheme((await call('theme')).theme); } catch { /* "Système" stays shown */ }
})();
$('theme').addEventListener('click', async () => {
  const wanted = NEXT_THEME[$('theme').dataset.theme] ?? 'system';
  try { showTheme((await call('themeSet', wanted)).theme); }
  catch (error) {
    if (error.message !== 'STALE') say(errorText(error), true);
    try { showTheme((await call('theme')).theme); } catch { /* keep the shown choice */ }
  }
});

/* Wide view: the page takes the whole window width (kept in this browser profile). The history redraws its charts
   on resize, so a resize event lets it lay them out for the new width. */
const WIDE_KEY = 'tadomngr.wide';
function showWide(wide) {
  document.body.classList.toggle('wide', wide);
  const button = $('wide');
  button.setAttribute('aria-pressed', String(wide));
  const label = wide ? 'Revenir à la largeur normale' : 'Occuper toute la largeur de la fenêtre';
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
}
showWide(localStorage.getItem(WIDE_KEY) === 'true');
$('wide').addEventListener('click', () => {
  const wide = !document.body.classList.contains('wide');
  localStorage.setItem(WIDE_KEY, String(wide));
  showWide(wide);
  window.dispatchEvent(new Event('resize'));
});

/* The status bar wraps onto more lines when the window is narrow: the page keeps room for its actual height. */
new ResizeObserver(([entry]) => {
  document.body.style.setProperty('--statusbar-height', Math.ceil(entry.borderBoxSize[0].blockSize) + 'px');
}).observe($('statusbar'));

/* About: name, version (from package.json, via the main process) and credit. Usable at any time. */
$('about-open').addEventListener('click', async () => {
  try {
    const info = await call('about');
    $('about-version').textContent = 'Version ' + info.version;
    $('about-credit').textContent = info.credit;
  } catch { /* the static text stays */ }
  $('about').showModal();
});

// At launch: with the relay on and the tado° server unreachable, Tado° Manager starts in local mode by itself.
run(async () => {
  // "Stay signed in" needs the system keyring, like the bridge pairing.
  try {
    if (!(await call('localStatus')).available) {
      $('remember').checked = false; $('remember').disabled = true; $('remember').dataset.blocked = 'true';
      $('remember-hint').textContent = 'Indisponible : aucun trousseau système (Secret Service / KWallet) n’est accessible.';
    }
  } catch { /* informative only */ }
  const session = await call('startup');
  if (session.bridgeUnreachable) say('Internet et bridge injoignables : aucun pilotage possible pour l’instant.', true);
  if (session.expired) say('La session tado° gardée sur cet ordinateur a expiré : reconnectez-vous.', true);
  if (!session.connected) return;
  connected(session);
  $('welcome').hidden = true;
  if (session.offline) {
    say('Session tado° restaurée, mais tado° est injoignable pour l’instant.', true);
    $('retry-homes').hidden = false;
    return;
  }
  await loadHomes();
  if (session.outage) say('Internet injoignable au démarrage : Tado° Manager pilote en local.', true);
});
setInterval(() => { void updateBanner(); }, 60000);
/* Homes not read (no network at start-up, or the machine went to sleep meanwhile): the button tries again, and so do
   the return of the network and the window being shown. No timer: each try costs a request on the tado° quota. */
const retryHomes = () => { if (!$('retry-homes').hidden && !busy) run(loadHomes); };
$('retry-homes').addEventListener('click', () => run(loadHomes));
// Right after the network comes back, the name resolution may not be ready yet.
window.addEventListener('online', () => setTimeout(retryHomes, 3000));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryHomes(); });
