/* No network or credentials here: only the narrowly scoped preload API. */
const $ = id => document.getElementById(id);
let homes = [], activeHome = null, rooms = [], busy = false, localMode = false;
/* What the page says for an error code: its text in the interface language (renderer/i18n.js), or undefined when the
   code has none. */
const message = code => (code && hasText('error.' + code) ? t('error.' + code) : undefined);
/* The calls that send a command to tado° (the same list as the main process's quota). When one fails on the way,
   tado° may still have applied it: only then does the message say so. */
const SENDS_COMMAND = new Set(['command', 'homeAction', 'identify']);
/* What the page says for an error. A code without its own text shows the code, so it can be reported; an INVALID_…
   one is a request Tado° Manager refused itself before sending (a bug, not a tado° answer). An exception of the page
   itself (no code) shows its type and message: they hold no account data. */
function errorText(error) {
  const code = error?.message ?? '';
  if (!/^[A-Z][A-Z_]+$/.test(code)) {
    console.error(error);
    return t('error.page', { detail: `${error?.name ?? 'Error'}: ${code}`.slice(0, 200) });
  }
  if (message(code)) return message(code) + (error.command && ['NETWORK_ERROR', 'TIMEOUT'].includes(code) ? t('error.maybeApplied') : '');
  if (code.startsWith('INVALID_')) return t('error.refused', { code });
  return t('error.unexpected', { code });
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
      + (detail?.retryAfter != null ? t('error.retryAfter', { seconds: detail.retryAfter }) : ''), true);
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
function numeric(value) { return Number.isFinite(value) ? value.toLocaleString(locale(), { maximumFractionDigits: 1 }) : '—'; }
// Redrawing empties then refills a container: the page height collapses meanwhile and the browser clamps the
// scroll position to the top. Remember it (window and the given scrolling elements) and put it back afterwards.
function keepScroll(draw, ...scrollers) {
  const x = window.scrollX, y = window.scrollY, inner = scrollers.filter(Boolean).map(el => [el, el.scrollTop]);
  try { return draw(); } finally {
    if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
    for (const [el, top] of inner) if (el.scrollTop !== top) el.scrollTop = top;
  }
}
const knownAway = new Map();
// When the rooms were last read (the status bar says it).
let updatedAt = null;
const showUpdated = () => { $('updated').textContent = updatedAt ? t('status.updated', { time: new Date(updatedAt).toLocaleTimeString(locale()) }) : ''; };
async function refresh() {
  if (!activeHome) return;
  say(t('rooms.reading'));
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
  updatedAt = Date.now(); showUpdated();
  say(rooms.length ? '' : t('rooms.none'));
  // A cloud reading can be older than what the bridge has pushed since: the live values stay on top.
  await pullLive();
  await updateCopy();
  // The relay setting needs the home (CLASSIC) and the pairing: decided once the home is known.
  await loadAutopilot();
  if (!localMode) await loadReconcile();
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
    if (card.knob && !card.classList.contains('flipped')) followSetpoint(card.knob, room);
    if (before !== room.current) {
      card.classList.add('live-flash');
      setTimeout(() => card.classList.remove('live-flash'), 1500);
    }
  }
}
// The last values shown, so that a change of language can write them again.
let liveShown = [null, null];
function showLive(source, updatedAt) {
  liveShown = [source, updatedAt];
  const pill = $('sb-live');
  pill.hidden = !source;
  if (!source) return;
  pill.dataset.tone = 'live';
  pill.textContent = source === 'events' ? t('live.events') : t('live.polling');
  pill.title = (source === 'events' ? t('live.eventsTitle') : t('live.pollingTitle'))
    + (updatedAt ? t('live.last', { time: new Date(updatedAt).toLocaleTimeString(locale()) }) : '');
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
    cost = t('ap.copyCost', { atLeast: c.atLeast, n: c.requests });
  } catch { /* informative only */ }
  $('copy-info').textContent = (home?.copiedAt
    ? t('ap.copyDone', { date: new Date(home.copiedAt).toLocaleString(locale()), n: home.programmes })
    : t('ap.copyNone')) + cost;
}
$('copy-schedules').addEventListener('click', () => run(async () => {
  say(t('ap.copying'));
  const result = await call('copySchedules', activeHome.id);
  say(t('ap.copied', { n: result.rooms })
    + (result.failed.length ? t('ap.notCopied', { list: result.failed.join(', ') }) : ''), result.failed.length > 0);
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
  if (!activeHome) { $('rooms').replaceChildren(); say(t('homes.none')); return; }
  showGeneration();
  await refresh();
}
const showGeneration = () => { $('generation').textContent = !activeHome ? '' : activeHome.generation === 'LINE_X' ? 'tado° X' : t('status.classic'); };
const HOMEKIT_MODES = ['HEAT', 'AUTO', 'OFF', 'COOL'];
/* Temperature kept by Tado° Manager: the last state of the pilot in charge (cloud or local), from loadAutopilot.
   A range is centred on the temperature chosen on the card, with the delta chosen there too. */
let pilotState = null;
const DEFAULT_DELTA = 0.5;
const deltaOf = room => pilotState?.settings.deltas?.[`${activeHome?.id}:${room.id}`] ?? DEFAULT_DELTA;
function heldRange(room) {
  const key = `${activeHome?.id}:${room.id}`, range = pilotState?.settings.ranges?.[key];
  if (!range || range.until <= Date.now() || (!localMode && range.generation !== activeHome.generation)) return null;
  return { ...range, celsius: Number(((range.min + range.max) / 2).toFixed(2)), phase: pilotState.rangeStates?.[key] ?? 'waiting' };
}
// A fixed temperature held over HomeKit for its duration (local mode only: in the cloud, tado° does it).
function heldFixed(room) {
  const fixed = localMode ? pilotState?.settings.fixed?.[`${activeHome?.id}:${room.id}`] : null;
  return fixed && !(fixed.until <= Date.now()) ? fixed : null;
}
// The Tado° Manager schedule of a room (cloud mode only): in the page, it stands in for the tado° programme.
function roomProgramOf(room) {
  const program = localMode ? null : pilotState?.settings.programs?.[`${activeHome?.id}:${room.id}`];
  return program?.generation === activeHome?.generation ? program : null;
}
// What it does now (cloud-ranges.mjs), and the command of its slot in force; null when something else applies.
const programState = room => (roomProgramOf(room) ? pilotState.programStates?.[`${activeHome.id}:${room.id}`] ?? null : null);
// A temperature chosen by hand goes before the schedule: whether one does now, and the state in words.
const programPaused = room => ['replaced', 'override', 'paused'].includes(programState(room));
function programStateText(room, state = programState(room)) {
  if (!['replaced', 'override'].includes(state)) return t('roomProgram.state.' + state);
  const until = state === 'replaced' ? heldRange(room)?.until : room.until;
  return t('roomProgram.state.' + state, { until: until > Date.now() ? t('room.until', { time: whenTime(until) }) : t('roomProgram.noEnd') });
}
/* When the programme the room goes back to next changes (timestamp, null when unknown): its Tado° Manager schedule, or
   the tado° one. */
const nextChange = room => (roomProgramOf(room) ? pilotState.programNext?.[`${activeHome.id}:${room.id}`] : room.nextBlockAt) ?? null;
// Whether a command made by hand holds the room, or the app's own timed one (cloud mode).
const byHand = room => !room.local && !!room.manual && !(Number.isFinite(room.until) && room.until <= Date.now());
// The slot of the schedule that drives the room now: its own temperature and margin, not the thresholds sent.
function slotNow(room) {
  if (programState(room) !== 'running') return null;
  const { slots, timeZone } = roomProgramOf(room), now = scheduleNow(timeZone);
  return programDay(slots, WEEK.indexOf(now.day)).find(p => p.from <= now.minute && now.minute < p.to) ?? null;
}
/* What is in force in a room, as the settings of its card show it when they open: what was set by hand (a range or a
   temperature, with what is left of it), the slot of its Tado° Manager schedule, or the setpoint of the tado° programme. */
function currentSetting(room) {
  const held = heldRange(room), slot = held ? null : slotNow(room), fixed = heldFixed(room);
  if (held) return { celsius: held.celsius, delta: Number(((held.max - held.min) / 2).toFixed(2)), hand: true, until: held.until ?? null };
  if (slot) return { celsius: slot.celsius, delta: slot.delta, hand: false };
  const { power, celsius, until } = fixed ?? { power: room.power, celsius: room.target, until: room.until };
  return { celsius: power === 'OFF' ? 'OFF' : Number.isFinite(celsius) ? celsius : null, delta: null,
    hand: !!fixed || byHand(room), until: until ?? null };
}
function runningSlot(room) {
  const slot = programState(room) === 'running' ? pilotState.slots?.[`${activeHome.id}:${room.id}`] : null;
  return slot && slot.until > Date.now() ? slot : null;
}
// Held, and neither suspended (away) nor overridden by a home action.
const holding = room => { const range = heldRange(room); return range && !['away', 'manual'].includes(range.phase) ? range : null; };
const badgeText = room => (!room.online ? t('room.offline') : holding(room) ? t('room.held') + (holding(room).until ? t('room.until', { time: whenTime(holding(room).until) }) : '') : heldFixed(room) ? manualText({ ...room, ...heldFixed(room), until: heldFixed(room).until ?? null }) : room.local ? (HOMEKIT_MODES.includes(room.homekitMode) ? t('homekit.' + room.homekitMode) : 'HomeKit')
  : runningSlot(room) ? t('roomProgram.title') : byHand(room) ? manualText(room) : room.away ? t('room.away') : t('room.schedule'));
// A manual command, with its end when tado° gives it; a setpoint at the room's maximum is a boost.
function manualText(room) {
  const boost = room.power !== 'OFF' && Number.isFinite(room.target) && Number.isFinite(room.scale?.max) && room.target >= room.scale.max;
  const until = Number.isFinite(room.until) && room.until > Date.now() ? t('room.until', { time: whenTime(room.until) }) : '';
  return (boost ? t('room.boost') : room.power === 'OFF' ? t('room.off') : t('room.manual')) + until;
}
const detailsText = room => t('room.details', { humidity: numeric(room.humidity),
  target: holding(room) ? `${numeric(holding(room).celsius)} °C ± ${numeric(deltaOf(room))}` : room.power === 'OFF' ? 'OFF' : numeric(room.target) + ' °C' }) + (room.heating ? t('room.heatingNow') : '');
/* Heating intensity in three states. In the cloud, from the power tado° asks of the room's valves; over HomeKit,
   which gives no power, only whether the room heats. 0: no heating, 1: moderate (up to 50 %), 2: strong (above 50 %).
   null: unknown, no icon. */
function heatLevel(room) {
  if (room.power === 'OFF') return 0;
  if (Number.isFinite(room.heatingPower)) return room.heatingPower === 0 ? 0 : room.heatingPower <= 50 ? 1 : 2;
  return room.heating === true ? 1 : room.heating === false ? 0 : null;
}
const FLAME = 'M12 2.5c.4 3.2 2.6 4.9 4.3 7.1A7.1 7.1 0 1 1 5.3 11c.8-1.6 2.2-2.6 2.5-4.6 1.5 1.1 2.3 2.6 2.4 4.2C11.8 8.6 12.5 5.6 12 2.5z';
const CORE = 'M12 12.6c1.3 1.4 2.6 2.6 2.6 4.4a2.6 2.6 0 0 1-5.2 0c0-1.3.7-2.1 1.5-2.8.3.6.7 1 1.1 1.1-.2-.9-.3-1.7 0-2.7z';
function heatIcon(room) {
  const level = heatLevel(room);
  const wrap = node('span', undefined, 'heat');
  if (level === null) { wrap.hidden = true; return wrap; }
  wrap.dataset.level = String(level);
  const title = t('heat.' + level) + (Number.isFinite(room.heatingPower) && room.power !== 'OFF' ? ` (${room.heatingPower} %)`
    : level === 1 && room.local ? t('heat.noIntensity') : '');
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
  // A held room whose heating is paused is not switched off.
  const off = room.power === 'OFF' && !holding(room);
  card.classList.toggle('off', off);
  const tone = off ? null : toneOf(room.current);
  // Only the tone is set here: the tint, border and ink are mixed from it in the style sheet, per theme.
  if (tone) card.style.setProperty('--tone', `rgb(${tone})`); else card.style.removeProperty('--tone');
  card.classList.toggle('toned', !!tone);
}

// The knob of a closed card: the temperature in force, when it is known.
function followSetpoint(knob, room) {
  const { celsius } = currentSetting(room);
  if (celsius !== null) knob.value = celsius;
}
// The front's state fields, updated in place (live values, acknowledged command).
function showState(card, room) {
  card.querySelector('.temperature').textContent = numeric(room.current) + ' °C';
  paintCard(card, room);
  card.querySelector('.details').textContent = detailsText(room);
  card.querySelector('.heat')?.replaceWith(heatIcon(room));
  for (const badge of card.querySelectorAll('.badge')) badge.textContent = badgeText(room);
  const note = card.querySelector('.program-note');
  if (note) note.hidden = !programPaused(room);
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
function createKnob({ min, max, step, value, label, onEnter, onChange }) {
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
    knob.setAttribute('aria-valuetext', off ? t('room.off') : numeric(current) + ' °C');
  };
  const set = v => { off = v === 'OFF'; if (!off) current = clamp(v); show(); onChange?.(); };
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
   value: { mode: 'TIMER', seconds } | { mode: 'NEXT_TIME_BLOCK' } | { mode: 'MANUAL' }.
   next(): when the programme next changes, and the longest end possible, if any. */
const SPAN_NOTCH = 15, SPAN_MAX = 720, SPAN_FINITE = 0.84, SPAN_MAGNET = 0.024; // magnet: about ±20 min around the marker
const spanRatio = minutes => Math.min(1, minutes / SPAN_MAX) * SPAN_FINITE;
const clockTime = ms => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
// With its day when it is not within a day.
const whenTime = ms => (ms - Date.now() < 86400000 ? clockTime(ms)
  : new Date(ms).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
const spanText = minutes => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ' ' + String(minutes % 60).padStart(2, '0') : ''}`);
function createDuration({ next, label }) {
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
  let nextMinutes = null, nextBlockAt = null, capped = false;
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
    markerLabel.textContent = t('span.next') + (nextMinutes !== null ? ' · ' + whenTime(nextBlockAt) : '');
    const text = value.mode === 'MANUAL' ? t('span.manual')
      : value.mode === 'NEXT_TIME_BLOCK' ? capped ? t('span.capped', { time: whenTime(Date.now() + 86400000) })
        : t('span.untilNext') + (nextMinutes !== null ? ` (${whenTime(nextBlockAt)})` : t('span.ofSchedule'))
      : t('span.timer', { span: spanText(Math.ceil(value.seconds / 60)), time: whenTime(Date.now() + value.seconds * 1000) });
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
    let i = list.findIndex(v => same(v, value));
    // What is left of a temperature set by hand can fall between two notches.
    if (i < 0) { i = list.findIndex(v => ratioOf(v) > ratioOf(value)); if (by > 0) i--; }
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
    ({ at: nextBlockAt, capped = false } = next());
    nextMinutes = Number.isFinite(nextBlockAt) && nextBlockAt > Date.now() ? Math.round((nextBlockAt - Date.now()) / 60000) : null;
    show();
  };
  refresh();
  return { element: slider, refresh, get value() { return value; },
    // Back to the default, or to what is left of the temperature set by hand (held).
    reset(held = null, fallback = 'NEXT_TIME_BLOCK') {
      refresh();
      set(!held ? { mode: fallback } : !held.until ? { mode: 'MANUAL' }
        : Math.abs(held.until - nextBlockAt) < 90000 ? { mode: 'NEXT_TIME_BLOCK' }
          : { mode: 'TIMER', seconds: Math.max(60, Math.round((held.until - Date.now()) / 1000)) });
    } };
}

/* Room cards. The front only shows the room's state; a click (or Enter / Space) on a controllable card flips it, and
   the back holds the controls. The card turns back only when the form is validated (a command sent) or cancelled
   (Annuler, Échap). One card is open at a time; the hidden face is inert, so it can be neither focused nor clicked. */
const openCard = () => $('rooms').querySelector('article.room.flipped');
// A room's name, its number when tado° gives none.
const roomName = room => room.name || t('room.name', { id: room.id });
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
function renderRooms() { keepScroll(drawRooms); }
function drawRooms() {
  // The tiles have their own grid, so that the home actions below them do not take a tile's row height.
  const tiles = node('div', undefined, 'tiles');
  $('rooms').replaceChildren(tiles);
  for (const room of rooms) {
    const card = node('article', undefined, 'room');
    card.dataset.room = String(room.id);
    paintCard(card, room);
    const inner = node('div', undefined, 'flip');
    const front = node('div', undefined, 'face front');
    front.append(heatIcon(room), node('h2', roomName(room)), node('span', badgeText(room), 'badge'),
      node('p', numeric(room.current) + ' °C', 'temperature'), node('p', detailsText(room), 'details'));
    const note = node('p', t('roomProgram.pausedNote'), 'program-note');
    note.hidden = !programPaused(room);
    front.append(note);
    if (room.local && room.lowBattery) front.append(node('p', t('room.lowBattery'), 'battery'));
    if (room.local) {
      front.append(node('p', room.program
        ? t('room.program', { setting: room.program.power === 'OFF' ? t('room.programOff') : numeric(room.program.celsius) + ' °C',
          until: room.program.until === '00:00' ? t('room.midnight') : room.program.until })
        : t('room.noCopy'), 'details'));
    }
    inner.append(front);
    card.append(inner);
    if (!room.controllable) {
      front.append(node('p', t('room.readOnly'), 'readonly'));
      tiles.append(card); continue;
    }
    card.classList.add('controllable');
    front.tabIndex = 0;
    front.setAttribute('role', 'button');
    front.setAttribute('aria-expanded', 'false');
    front.setAttribute('aria-label', t('room.adjust', { name: roomName(room) }));
    front.append(node('p', t('room.clickHint'), 'flip-hint'));

    const back = node('form', undefined, 'face back');
    back.noValidate = true;
    back.inert = true;
    // The room object follows the live values: the form always starts from what is in force.
    let setting = currentSetting(room);
    const current = () => setting.celsius ?? room.scale.min;
    const knob = createKnob({ ...room.scale, value: current(), label: t('room.setpointOf', { name: room.name || t('room.this') }),
      onEnter: () => back.requestSubmit(), onChange: () => showHold() });
    card.knob = knob;
    const label = node('div', undefined, 'setpoint');
    label.append(node('span', t('room.setpoint'), 'setpoint-title'), knob.element);
    // A fixed temperature over a Tado° Manager schedule is a tado° timer: 24 h at most.
    const next = () => {
      const at = nextChange(room);
      return { at, capped: !!roomProgramOf(room) && !keeping() && at - Date.now() > 86400000 };
    };
    let hold, keep;
    const keeping = () => !!hold && !hold.hidden && keep.checked && !knob.off;
    const span = createDuration({ next, label: t('room.durationOf', { name: room.name || t('room.this') }) });
    card.duration = span;
    const duration = node('div', undefined, 'duration');
    duration.append(node('span', t('room.duration'), 'setpoint-title'), span.element);
    if (room.local && !room.resume) duration.append(node('p', t('room.noResume'), 'hint'));
    // Keeping the temperature: with the box ticked, Apply starts (or moves) the range around the knob's temperature.
    hold = node('div', undefined, 'hold'); keep = node('input');
    const keepLabel = node('label'), margin = node('input'), keepRange = node('span', undefined, 'hold-range');
    keep.type = 'checkbox';
    keepLabel.append(keep, node('span', t('room.keep')));
    Object.assign(margin, { type: 'number', min: '0.1', max: '5', step: '0.1', required: true });
    margin.setAttribute('aria-label', t('room.margin', { name: room.name || t('room.this') }));
    hold.append(keepLabel, margin, node('span', '°C'), keepRange);
    // The margin typed here; until then, the one in force, or the room's last one (known once loadAutopilot has answered).
    let marginEdited = false;
    hold.hidden = !room.local && room.type !== 'HEATING';
    function showHold() {
      if (!marginEdited) margin.value = String(setting.delta ?? deltaOf(room));
      const delta = margin.valueAsNumber;
      keepRange.textContent = knob.off || !margin.validity.valid ? '' : t('room.keepRange', { min: numeric(knob.value - delta), max: numeric(knob.value + delta) });
      keep.dataset.blocked = String(knob.off);
      keep.disabled = busy || knob.off;
      margin.dataset.blocked = String(!keeping());
      margin.disabled = busy || !keeping();
      span.refresh();
    }
    keep.addEventListener('change', showHold);
    margin.addEventListener('input', () => { marginEdited = true; showHold(); });
    card.resetHold = () => { marginEdited = false; setting = currentSetting(room); keep.checked = setting.delta !== null; knob.value = current();
      span.reset(setting.hand ? setting : null, room.local && !nextChange(room) ? 'MANUAL' : undefined); showHold(); };
    card.showHold = showHold;
    card.resetHold();
    const buttons = node('div', undefined, 'buttons');
    // Switching off is the knob's OFF notch, validated with Apply: no separate button.
    const actions = [[t('room.apply'), 'set', null]];
    // One Programme button, which opens the schedule; without one to show, it gives control back directly.
    if (!canShowProgram(room) && (!room.local || room.resume)) actions.push([t(room.local ? 'room.automatic' : 'room.resume'), 'resume', null]);
    // Validating: the command is sent, and only once it is acknowledged does the card turn back.
    const send = (action, power) => run(async () => {
      if (action === 'set' && keeping()) {
        const delta = margin.valueAsNumber;
        const result = await call('autopilotRange', activeHome.id, room.id, knob.value, activeHome.generation, delta,
          span.value);
        if (result.cancelled) { say(t('room.cancelled')); return; }
        say(t('room.keepOn', { room: roomName(room) }));
        if (result.setting && acknowledged(room, 'set', result.setting.power, result.setting.celsius)) room.until = result.until ?? null;
        flipCard(card, false);
        await loadAutopilot();
        return;
      }
      const held = !!heldRange(room), end = span.value.mode === 'TIMER' ? Date.now() + span.value.seconds * 1000
        : span.value.mode === 'NEXT_TIME_BLOCK' ? (roomProgramOf(room) ? Math.min(nextChange(room), Date.now() + 86400000) : nextChange(room)) : null;
      if (action === 'set') power = knob.off ? 'OFF' : 'ON';
      const result = await call('command', activeHome.id, activeHome.generation, room.id,
        { action, power, temperature: knob.value, mode: span.value.mode, seconds: span.value.seconds });
      if (result.cancelled) { say(t('room.cancelled')); return; }
      say(t('room.sent'));
      // Deliberately separate command acknowledgement from a potentially failing read: no new reading here (quota),
      // the card shows what the acknowledged command changed.
      if (acknowledged(room, action, power, knob.value)) {
        room.until = action === 'set' ? end : null;
        showState(card, room);
      }
      flipCard(card, false);
      if (held || localMode || roomProgramOf(room)) await loadAutopilot();
    });
    for (const [title, action, power] of actions) {
      const button = node('button', title, action === 'set' ? 'primary' : undefined);
      // Apply is the form's submit (Enter on the knob); the others send their own command.
      button.type = action === 'set' ? 'submit' : 'button';
      if (button.type === 'button') button.addEventListener('click', () => send(action, power));
      buttons.append(button);
    }
    if (canShowProgram(room)) {
      const program = node('button', t('room.resume'));
      program.type = 'button';
      program.addEventListener('click', () => run(() => showProgram(room)));
      buttons.append(program);
    }
    back.addEventListener('submit', event => {
      event.preventDefault();
      // Checked here, before run() disables the field.
      if (!keeping() || margin.reportValidity()) send('set');
    });
    // Closing: nothing is sent, the form gets back the room's values.
    const cancel = () => { card.resetHold(); flipCard(card, false); };
    const close = node('button', t('common.close'), 'cancel');
    close.type = 'button';
    close.dataset.free = 'true';
    close.addEventListener('click', cancel);
    back.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } });
    // What drives the room now, as on the front.
    back.append(node('h2', roomName(room)), node('span', badgeText(room), 'badge'), label, hold, duration, buttons, close);
    inner.append(back);

    const open = () => {
      if (card.classList.contains('flipped')) return;
      const other = openCard();
      if (other) other.querySelector('.back button.cancel').click();
      card.resetHold();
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
  VA01: 'valve', VA02: 'valve', VA04: 'valve', RU01: 'thermostat', RU02: 'thermostat', RU04: 'thermostat',
  SU02: 'sensor', BU01: 'box', BR02: 'receiver', BP02: 'box', WR01: 'ac', WR02: 'ac',
  IB01: 'bridge', GW01: 'bridge', GW02: 'bridge', GW03: 'bridge',
};
const deviceType = code => t('device.type.' + ((code && DEVICE_TYPES[code]) || 'other'));
function deviceRow(device, room) {
  const row = node('li', undefined, 'device');
  const head = node('div', undefined, 'device-head');
  // First line: the device's name; second line: its reference, with the blink button.
  head.append(node('strong', deviceType(device.type)));
  const ref = node('div', undefined, 'device-ref');
  ref.append(node('span', [device.type, device.serial].filter(Boolean).join(' · '), 'device-serial'));
  const tags = node('div', undefined, 'device-tags');
  const tag = (text, kind) => tags.append(node('span', text, 'device-tag' + (kind ? ' ' + kind : '')));
  if (device.leader) tag(t('device.leader'), 'lead');
  if (device.ui && !device.leader) tag(t('device.ui'));
  if (room.local) {
    tag(device.homekit ? t('device.homekit') : t('device.noHomekit'), device.homekit ? 'ok' : 'muted');
    if (device.leader && room.lowBattery) tag(t('device.lowBattery'), 'warn');
  } else {
    if (device.connected === true) tag(t('device.online'), 'ok');
    else if (device.connected === false) tag(t('device.offline') + (device.lastSeen ? t('device.since', { date: new Date(device.lastSeen).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) }) : ''), 'warn');
    if (device.battery === 'LOW') tag(t('device.lowBattery'), 'warn');
    else if (device.battery === 'NORMAL') tag(t('device.batteryOk'), 'ok');
    if (device.childLock === true) tag(t('device.childLock'));
    if (device.mounted && device.mounted !== 'CALIBRATED') tag(t('device.uncalibrated'), 'warn');
    if (device.firmware) tag(t('device.firmware', { version: device.firmware }), 'muted');
  }
  row.append(head, ref, tags);
  // Blink: makes the device show itself (LED or screen), to find it in the room. Cloud only, when tado° allows it.
  if (!room.local && device.identify) {
    const blink = node('button', undefined, 'device-blink');
    blink.type = 'button';
    blink.append(homeIcon(['M12 3v2', 'M12 19v2', 'M4.2 4.2l1.4 1.4', 'M18.4 18.4l1.4 1.4', 'M3 12h2', 'M19 12h2', 'M4.2 19.8l1.4-1.4', 'M18.4 5.6l1.4-1.4', 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8']),
      node('span', t('device.blink')));
    blink.title = t('device.blinkTitle', { device: deviceType(device.type).toLowerCase(), serial: device.serial });
    blink.addEventListener('click', () => run(async () => {
      await call('identify', activeHome.id, activeHome.generation, device.serial);
      say(t('device.blinking', { device: deviceType(device.type), serial: device.serial, room: room.name || t('room.nameLower', { id: room.id }) }));
      blink.classList.add('blinking');
      setTimeout(() => blink.classList.remove('blinking'), 6000);
    }));
    ref.append(blink);
  }
  return row;
}
function renderDevices() { keepScroll(drawDevices); }
function drawDevices() {
  const section = $('devices');
  section.replaceChildren();
  if (!activeHome) return;
  const listed = rooms.filter(r => Array.isArray(r.devices));
  if (!listed.length) {
    section.append(node('p', rooms.length ? t('devices.none') : t('devices.noRoom'), 'devices-empty'));
    return;
  }
  const tiles = node('div', undefined, 'tiles');
  section.append(tiles);
  for (const room of listed) {
    const block = node('article', undefined, 'device-room');
    const title = node('h2', roomName(room));
    title.append(node('span', t('devices.count', { n: room.devices.length }), 'device-count'));
    const list = node('ul', undefined, 'device-list');
    // The leader first, then by type and serial.
    for (const device of [...room.devices].sort((a, b) => Number(b.leader) - Number(a.leader) || String(a.type).localeCompare(String(b.type)) || a.serial.localeCompare(b.serial))) {
      list.append(deviceRow(device, room));
    }
    if (!room.devices.length) list.append(node('li', t('devices.empty'), 'device-none'));
    block.append(title, list);
    tiles.append(block);
  }
  const source = localMode ? t('devices.sourceLocal') : t('devices.sourceCloud');
  section.append(node('p', source, 'devices-note'));
}

/* Home-wide actions, under the cards (cloud mode only: presence and the grouped commands are tado° services).
   Four buttons side by side: away / back home, Programme, Boost and OFF. Each is one request, confirmed natively.
   The presence button follows the last reading (and what an acknowledged action changed): the home is away when its
   rooms say so (classic homes; unknown on tado° X until an action). */
/* The schedule of a heating room, in one window: its Tado° Manager slots to edit, drawn over the tado° programme. That one
   is read from tado° (two requests, then kept five minutes); in local mode it is the copy made for the autopilot, and
   nothing can be edited. */
const SCHEDULE_DAYS = ['MONDAY_TO_SUNDAY', 'MONDAY_TO_FRIDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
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
const canEditProgram = room => !localMode && room.type === 'HEATING' && room.controllable;
const canShowProgram = room => canEditProgram(room) || canShowSchedule(room);
// The room whose schedule is open: { id, generation, room, target, editable, timeZone, schedule, failure }.
let programFor = null;
async function showProgram(room) {
  const { id, generation } = activeHome, editable = canEditProgram(room);
  say(t('schedule.reading'));
  const { slots, timeZone } = editable ? await call('roomProgramGet', id, generation, room.id) : { slots: [], timeZone: null };
  let schedule = null, failure = null;
  // The tado° programme is only the background: without it (tado° X, quota), the slots can still be edited.
  if (canShowSchedule(room)) {
    try { schedule = await call('schedule', id, generation, room.id); }
    catch (error) { if (!editable || error.message === 'STALE') throw error; failure = error; }
  }
  say('');
  programFor = { id, generation, room: room.id, target: room, editable, timeZone, schedule, failure };
  programSlots.replaceChildren();
  slots.forEach(slot => addProgramSlot(slot));
  showProgramError('');
  $('schedule-days').replaceChildren();
  drawProgram();
  $('room-program').showModal();
  // The focus goes to the first control: start from the top all the same.
  $('room-program').scrollTop = 0;
}
// The whole window, in the current language; the slots being edited are left as they are.
function drawProgram() {
  const { target, editable, timeZone } = programFor;
  $('room-program-title').textContent = t(editable ? 'roomProgram.title' : 'schedule.title') + ' · ' + roomName(target);
  $('room-program-form').hidden = $('room-program-files').hidden = $('room-program-save').hidden = !editable;
  $('room-program').classList.toggle('read-only', !editable);
  $('room-program-note').textContent = editable ? t('roomProgram.note', { timeZone }) : '';
  $('room-program-cloud').textContent = t(localMode ? 'schedule.resume' : 'roomProgram.release');
  $('room-program-cloud').hidden = localMode && !target.resume;
  $('room-program-close').textContent = t('common.close');
  showProgramState();
  drawSlots();
}
// The slots as they are in the editor, over the tado° programme. While one is incomplete, the last drawing stays.
function drawSlots() {
  if (!programFor) return;
  const { target, timeZone, schedule, failure } = programFor;
  const slots = [...programSlots.children].map(readSlot);
  if (slots.some(slot => !slot.start || !slot.end || !Number.isFinite(slot.celsius)) || programProblem(slots)) return;
  if (slots.length) renderProgram({ slots, timeZone }, schedule, failure);
  else if (schedule) renderSchedule(schedule);
  else {
    $('schedule-days').replaceChildren();
    $('schedule-meta').textContent = '';
    $('schedule-note').textContent = t('roomProgram.noCloud') + (failure ? ' ' + errorText(failure) : '');
  }
}
// What really drives the room now; follows each pass of the pilot.
function showProgramState() {
  if (!programFor) return;
  const room = rooms.find(r => r.id === programFor.room) ?? programFor.target;
  const line = $('schedule-state'), own = !!roomProgramOf(room), state = programState(room);
  line.hidden = !programFor.editable || (own && !state);
  line.textContent = state ? programStateText(room) : t('roomProgram.none');
  line.dataset.state = state ?? '';
  // Outside the slots, a command made by hand holds the room all the same.
  $('room-program-resume').hidden = !own || !(programPaused(room) || (state === 'off' && byHand(room)));
}
/* Ends what was set by hand. The room goes back to its Tado° Manager schedule or, with cloud, to the tado° programme for
   good: its slots are deleted. In local mode, it goes back to the copied programme. */
function leaveHand(cloud) {
  if (!programFor) return;
  const { id, generation, target } = programFor;
  void run(async () => {
    showProgramError('');
    let result;
    try { result = await call('command', id, generation, target.id, { action: 'resume', ...(cloud ? { cloud: true } : {}) }); }
    catch (error) {
      if (error.message === 'STALE') throw error;
      showProgramError(errorText(error));
      return;
    }
    if (result.cancelled) { showProgramError(t('room.cancelled')); return; }
    $('room-program').close();
    const card = $('rooms').querySelector(`article[data-room="${target.id}"]`);
    if (result.program) {
      if (result.setting) acknowledged(target, 'set', result.setting.power, result.setting.celsius);
    } else if (acknowledged(target, 'resume', null, target.target)) {
      target.until = null;
      if (card) showState(card, target);
    }
    if (card) flipCard(card, false);
    await loadAutopilot();
    say(t(result.program ? 'roomProgram.resumed' : cloud ? 'roomProgram.released' : 'room.sent'));
  });
}
$('room-program-resume').addEventListener('click', () => leaveHand(false));
$('room-program-cloud').addEventListener('click', () => leaveHand(!localMode));
const clockOf = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
function daysName(days) {
  if (days.length === 7) return t('schedule.day.MONDAY_TO_SUNDAY');
  if (days.join() === '1,2,3,4,5') return t('schedule.day.MONDAY_TO_FRIDAY');
  return days.map(day => t('schedule.day.' + WEEK[day])).join(', ');
}
/* One day: temperature over 24 hours. The tado° programme is the dashed outline behind; the slots cover it, each a bar up
   to its setpoint in the colour of its temperature, with the band of its margin around the top. */
const PLOT = { left: 30, right: 474, top: 12, bottom: 116 };
function programChart({ program, cloud }, scale, minuteNow) {
  const x = minute => PLOT.left + minute / DAY_MINUTES * (PLOT.right - PLOT.left);
  const y = celsius => PLOT.bottom - (celsius - scale.min) / (scale.max - scale.min) * (PLOT.bottom - PLOT.top);
  const svg = svgNode('svg', { viewBox: '0 0 480 134', class: 'prog-chart', 'aria-hidden': 'true' });
  for (let c = Math.ceil(scale.min / scale.step) * scale.step; c <= scale.max; c += scale.step) {
    svg.append(svgNode('line', { x1: PLOT.left, x2: PLOT.right, y1: y(c), y2: y(c), class: 'prog-grid' }));
    const label = svgNode('text', { x: PLOT.left - 5, y: y(c) + 3, 'text-anchor': 'end', class: 'prog-axis' });
    label.textContent = c + '°';
    svg.append(label);
  }
  for (const hour of [0, 6, 12, 18, 24]) {
    const label = svgNode('text', { x: x(hour * 60), y: 129, 'text-anchor': hour === 24 ? 'end' : hour ? 'middle' : 'start', class: 'prog-axis' });
    label.textContent = hour + ' h';
    svg.append(label);
  }
  // Switched off in tado°: along the bottom.
  let outline = '', last = null;
  for (const b of cloud) {
    const top = b.celsius === null ? PLOT.bottom : y(b.celsius);
    svg.append(svgNode('rect', { x: x(b.from), y: top, width: x(b.to) - x(b.from), height: PLOT.bottom - top, class: 'prog-cloud' }));
    outline += `${last === b.from ? 'L' : 'M'}${x(b.from)} ${top}H${x(b.to)}`;
    last = b.to;
  }
  for (const p of program) {
    const left = x(p.from), width = x(p.to) - left, bar = svgNode('g', { class: 'prog-slot' });
    bar.style.setProperty('--seg-tone', `rgb(${toneOf(p.celsius)})`);
    bar.append(svgNode('rect', { x: left, y: y(p.celsius), width, height: PLOT.bottom - y(p.celsius), class: 'prog-bar' }));
    if (p.delta !== null) {
      const high = y(p.celsius + p.delta);
      bar.append(svgNode('rect', { x: left, y: high, width, height: y(p.celsius - p.delta) - high, class: 'prog-margin' }));
    }
    bar.append(svgNode('line', { x1: left, x2: left + width, y1: y(p.celsius), y2: y(p.celsius), class: 'prog-top' }));
    svg.append(bar);
  }
  // Over the bars, so that what the slots replace can still be read.
  if (outline) svg.append(svgNode('path', { d: outline, class: 'prog-outline' }));
  for (const p of program) {
    if (x(p.to) - x(p.from) < 34) continue;
    const label = svgNode('text', { x: (x(p.from) + x(p.to)) / 2, y: PLOT.bottom - 6, 'text-anchor': 'middle', class: 'prog-value' });
    label.textContent = numeric(p.celsius) + '°';
    svg.append(label);
  }
  if (minuteNow !== null) svg.append(svgNode('line', { x1: x(minuteNow), x2: x(minuteNow), y1: PLOT.top - 6, y2: PLOT.bottom, class: 'prog-now' }));
  return svg;
}
function renderProgram(program, schedule, failure) {
  const now = scheduleNow(program.timeZone), today = WEEK.indexOf(now.day);
  $('schedule-meta').textContent = t('roomProgram.viewMeta');
  const groups = programWeek(program.slots, schedule);
  // The same temperature axis for every day, so that they compare.
  const values = groups.flatMap(g => [...g.program.flatMap(p => [p.celsius - (p.delta ?? 0), p.celsius + (p.delta ?? 0)]),
    ...g.cloud.map(b => b.celsius).filter(Number.isFinite)]);
  const scale = { min: Math.floor(Math.min(...values)) - 2, max: Math.ceil(Math.max(...values)) + 1 };
  scale.step = scale.max - scale.min > 12 ? 5 : 2;
  const legend = node('div', undefined, 'prog-legend');
  legend.append(node('span', t('roomProgram.title'), 'prog-key own'));
  if (schedule) legend.append(node('span', t('roomProgram.cloud'), 'prog-key cloud'));
  $('schedule-days').replaceChildren(legend, ...groups.map(group => {
    const isToday = group.days.includes(today);
    const day = node('section', undefined, 'sched-day' + (isToday ? ' today' : ''));
    const title = node('h3', daysName(group.days));
    if (isToday) title.append(node('span', t('schedule.today'), 'sched-today'));
    const list = node('ul', undefined, 'sched-list');
    for (const p of group.applied) {
      const current = isToday && p.from <= now.minute && now.minute < p.to, off = p.celsius === null;
      const item = node('li', undefined, [p.source === 'cloud' ? 'from-cloud' : '', current ? 'now' : ''].filter(Boolean).join(' '));
      const swatch = node('span', undefined, 'sched-swatch' + (off ? ' off' : ''));
      if (!off) swatch.style.setProperty('--seg-tone', `rgb(${toneOf(p.celsius)})`);
      item.append(swatch, node('span', `${clockOf(p.from)} – ${clockOf(p.to)}`, 'sched-time'),
        node('strong', off ? t('room.off') : `${numeric(p.celsius)} °C${p.delta ? ` ± ${numeric(p.delta)}` : ''}`),
        node('span', p.source === 'cloud' ? 'tado°' : 'Tado° Manager', 'sched-source'));
      if (current) item.append(node('span', t('schedule.now'), 'sched-now'));
      list.append(item);
    }
    if (!group.applied.length) list.append(node('li', t('roomProgram.noSlot')));
    day.append(title, programChart(group, scale, isToday ? now.minute : null), list);
    return day;
  }));
  $('schedule-note').textContent = schedule
    ? t('roomProgram.cloudNote', { when: new Date(schedule.readAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) })
    : t('roomProgram.noCloud') + (failure ? ' ' + errorText(failure) : '');
}
function renderSchedule(schedule) {
  const now = scheduleNow(schedule.timeZone);
  const today = todayType(schedule.timetable, now.day);
  $('schedule-meta').textContent = [0, 1, 2].includes(schedule.timetable) ? t('schedule.type.' + schedule.timetable) : '';
  const days = [...new Set(schedule.blocks.map(b => b.dayType))]
    .sort((a, b) => SCHEDULE_DAYS.indexOf(a) - SCHEDULE_DAYS.indexOf(b));
  $('schedule-days').replaceChildren(...days.map(dayType => {
    const blocks = schedule.blocks.filter(b => b.dayType === dayType).sort((a, b) => dayMinutes(a.start) - dayMinutes(b.start));
    const day = node('section', undefined, 'sched-day');
    if (dayType === today) day.classList.add('today');
    const title = node('h3', SCHEDULE_DAYS.includes(dayType) ? t('schedule.day.' + dayType) : dayType);
    if (dayType === today) title.append(node('span', t('schedule.today'), 'sched-today'));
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
        node('strong', b.power === 'OFF' ? t('room.off') : `${numeric(b.celsius)} °C`));
      if (current) item.append(node('span', t('schedule.now'), 'sched-now'));
      list.append(item);
    }
    const scale = node('div', undefined, 'sched-scale');
    scale.setAttribute('aria-hidden', 'true');
    for (const hour of ['0 h', '6 h', '12 h', '18 h', '24 h']) scale.append(node('span', hour));
    day.append(title, band, scale, list);
    return day;
  }));
  const when = new Date(schedule.readAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
  $('schedule-note').textContent = schedule.source === 'copy' ? t('schedule.copyNote', { when }) : t('schedule.tadoNote', { when });
}

const programSlots = $('room-program-slots');
$('room-program').addEventListener('close', () => { programFor = null; });
$('room-program-close').addEventListener('click', () => $('room-program').close());
$('room-program-add').addEventListener('click', () => { addProgramSlot(); drawSlots(); programSlots.lastElementChild?.scrollIntoView({ block: 'nearest' }); });
$('room-program-form').addEventListener('input', () => drawSlots());
/* A new slot follows the last one of the editor, on the same days. It starts with the margin set on the room's card; a
   saved one keeps its own, or none. Setpoint and margin follow the thermostat's step. */
function slotScale() {
  const { min = 5, max = 30, step = 0.1 } = programFor?.target.scale ?? {};
  return { min: Math.max(5, min), max: Math.min(30, max), step };
}
function newSlot() {
  const { min, max, step } = slotScale();
  const margin = programFor ? deltaOf(programFor.target) : DEFAULT_DELTA;
  const last = programSlots.lastElementChild ? readSlot(programSlots.lastElementChild) : null;
  const start = last?.end || '07:00';
  return { days: last?.days.length ? last.days : [1, 2, 3, 4, 5], start, end: clockOf((dayMinutes(start) + 120) % DAY_MINUTES),
    celsius: Math.min(Math.max(20, min), max), delta: Number((Math.max(1, Math.round(margin / step)) * step).toFixed(1)) };
}
const readSlot = block => ({
  days: [...block.querySelectorAll('input[type="checkbox"]:checked')].map(input => Number(input.value)),
  start: block.querySelector('[name="start"]').value, end: block.querySelector('[name="end"]').value,
  celsius: block.querySelector('[name="celsius"]').valueAsNumber,
  delta: block.querySelector('[name="delta"]').valueAsNumber || null,
});
function addProgramSlot(slot = newSlot()) {
  const block = node('fieldset', undefined, 'room-program-slot');
  block.append(node('legend'));
  const days = node('div', undefined, 'room-program-days');
  for (const index of [1, 2, 3, 4, 5, 6, 0]) {
    const label = node('label');
    const toggle = node('input');
    toggle.type = 'checkbox';
    toggle.value = String(index);
    toggle.checked = slot.days.includes(index);
    label.append(toggle, document.createTextNode(t('schedule.day.' + WEEK[index])));
    days.append(label);
  }
  block.append(days);
  const fields = node('div', undefined, 'room-program-fields');
  for (const [name, type, value] of [
    ['start', 'time', slot.start], ['end', 'time', slot.end], ['celsius', 'number', slot.celsius], ['delta', 'number', slot.delta],
  ]) {
    const label = node('label', t('roomProgram.' + name));
    const input = node('input');
    input.type = type; input.name = name;
    input.value = value ?? ''; input.required = name !== 'delta';
    if (type === 'number') {
      const { min, max, step } = slotScale();
      input.step = String(step);
      input.min = String(name === 'delta' ? step : min);
      input.max = name === 'delta' ? '5' : String(max);
    }
    label.append(input);
    fields.append(label);
  }
  const remove = node('button', t('roomProgram.remove'));
  remove.type = 'button';
  remove.addEventListener('click', () => { block.remove(); showProgramError(''); numberSlots(); drawSlots(); });
  fields.append(remove);
  block.append(fields);
  if (programSlots.childElementCount < 48) programSlots.append(block);
  numberSlots();
}
function numberSlots() {
  [...programSlots.children].forEach((block, i) => { block.querySelector('legend').textContent = t('roomProgram.slot', { n: i + 1 }); });
}
/* Export: the slots as they are in the editor, saved or not. Import: they replace those of the editor, and apply only once
   saved; closing the window drops them. */
async function programFileAction(action) {
  const opened = programFor;
  showProgramError('');
  try { return { opened, result: await action() }; }
  catch (error) {
    if (error.message === 'STALE') throw error;
    showProgramError(errorText(error));
    return {};
  }
}
$('room-program-export').addEventListener('click', () => {
  if (!programFor || !$('room-program-form').reportValidity()) return;
  const slots = programToSave();
  if (!slots) return;
  if (!slots.length) { showProgramError(t('roomProgram.nothingToExport')); return; }
  const { timeZone, target } = programFor;
  void run(async () => {
    const { opened, result } = await programFileAction(() => call('roomProgramExport', { timeZone, slots }, target.name));
    if (result?.file && programFor === opened) showProgramError(t('roomProgram.exported', { file: result.file }), [], true);
  });
});
$('room-program-import').addEventListener('click', () => {
  if (programFor) void run(async () => {
    const { opened, result } = await programFileAction(() => call('roomProgramImport'));
    if (!result?.slots || programFor !== opened) return;
    programSlots.replaceChildren();
    result.slots.forEach(slot => addProgramSlot(slot));
    drawSlots();
    showProgramError(t('roomProgram.imported', { n: result.slots.length, file: result.file }), [], true);
  });
});
// The slots of the editor, or null once told why they cannot be used.
function programToSave() {
  const slots = [...programSlots.children].map(readSlot), problem = programProblem(slots);
  if (!problem) return slots;
  showProgramError(t('roomProgram.bad.' + problem.reason, { rows: problem.rows.map(i => i + 1).join(' + ') }), problem.rows);
  return null;
}
// Why the slots cannot be saved, in view, with the rows concerned; or a notice (info).
function showProgramError(text, rows = [], info = false) {
  const line = $('room-program-error');
  line.classList.toggle('info', info);
  line.textContent = text;
  [...programSlots.children].forEach((block, i) => block.classList.toggle('refused', rows.includes(i)));
  if (text) (programSlots.children[rows.at(-1)] ?? line).scrollIntoView({ block: 'nearest' });
}
$('room-program-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!programFor) return;
  const { id, generation, room, target } = programFor;
  const slots = programToSave();
  if (!slots) return;
  void run(async () => {
    showProgramError('');
    let result;
    try { result = await call('roomProgramSet', id, generation, room, slots); }
    catch (error) {
      if (error.message === 'STALE') throw error;
      showProgramError(errorText(error));
      return;
    }
    if (!result.applied) { showProgramError(t(result.empty ? 'roomProgram.nothing' : 'roomProgram.cancelled')); return; }
    $('room-program').close();
    // Saved: out of the room's settings too, back to the front of its card.
    const card = $('rooms').querySelector(`article[data-room="${target.id}"]`);
    if (card) flipCard(card, false);
    if (result.setting) acknowledged(target, 'set', result.setting.power, result.setting.celsius);
    await loadAutopilot();
    const failed = !!result.error || ['retry', 'waiting'].includes(result.state);
    const text = !result.program ? t('roomProgram.removed') : t('roomProgram.saved') + ' ' + programStateText(target, result.state);
    say(text + (result.error ? ' ' + errorText(new Error(result.error)) : ''), failed);
  });
});

function homeIcon(paths) {
  const svg = svgNode('svg', { viewBox: '0 0 24 24', class: 'home-icon', 'aria-hidden': 'true' });
  for (const d of paths) svg.append(svgNode('path', { d }));
  return svg;
}
function homeBar() {
  const bar = node('div', undefined, 'home-actions');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('home.label'));
  const away = rooms.some(r => r.away === true);
  const presence = node('button', undefined, 'home-presence');
  presence.type = 'button';
  presence.setAttribute('aria-pressed', String(away));
  presence.append(homeIcon(away ? ['M3 11 12 4l9 7', 'M5 10v10h14V10', 'M10 20v-6h4v6']
    : ['M3 11 12 4l9 7', 'M5 10v10h8', 'M15 16h7', 'M19 13l3 3-3 3']),
  node('span', away ? t('home.back') : t('home.away')));
  presence.title = away ? t('home.awayTitle') : t('home.goAwayTitle');
  presence.addEventListener('click', () => homeAction(away ? 'home' : 'away'));

  // Two buttons: "OFF" switches every room off, "Programme" puts every room back on its programme.
  const off = node('button', undefined, 'home-off');
  off.type = 'button';
  off.append(homeIcon(['M12 3v9', 'M6.3 7.5a8 8 0 1 0 11.4 0']), node('span', 'OFF'));
  off.title = t('home.offTitle');
  off.addEventListener('click', () => homeAction('off'));
  const programme = node('button', undefined, 'home-programme');
  programme.type = 'button';
  programme.append(homeIcon(['M4 6h16v14H4z', 'M4 10h16', 'M8 3v5', 'M16 3v5']), node('span', t('home.programme')));
  programme.title = t('home.programmeTitle');
  programme.addEventListener('click', () => homeAction('resume'));

  const boost = node('button', undefined, 'home-boost');
  boost.type = 'button';
  boost.append(homeIcon(['M13 2 4 14h7l-1 8 9-12h-7z']), node('span', 'Boost'), node('small', '30 min · max'));
  boost.title = t('home.boostTitle');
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
    if (result.cancelled) { say(t('room.cancelled')); return; }
    if (kind === 'away' || kind === 'home') {
      knownAway.set(activeHome.id, kind === 'away');
      for (const room of rooms) {
        if (room.controllable) expectCloud(room, false, false, { power: room.power, target: room.target });
        room.away = kind === 'away';
      }
    }
    for (const { id, celsius, setting } of result.rooms ?? []) {
      const room = rooms.find(r => r.id === id);
      if (!room) continue;
      room.until = kind === 'boost' ? Date.now() + 30 * 60000 : null;
      // Back on a Tado° Manager slot: what the slot sent.
      if (setting) { acknowledged(room, 'set', setting.power, setting.celsius); continue; }
      acknowledged(room, kind === 'resume' ? 'resume' : 'set', kind === 'off' ? 'OFF' : 'ON', celsius ?? room.scale?.max);
    }
    for (const room of rooms) {
      const card = $('rooms').querySelector(`article[data-room="${room.id}"]`);
      if (!card) continue;
      showState(card, room);
      if (card.knob && !card.classList.contains('flipped')) followSetpoint(card.knob, room);
    }
    $('rooms').querySelector('.home-actions')?.replaceWith(homeBar());
    say(t('home.reading'));
    await new Promise(resolve => setTimeout(resolve, HOME_ACTION_SETTLE_MS));
    // An open card keeps its form: the reading would rebuild it.
    if (openCard()) { say(t('home.refreshToSee')); return; }
    await refresh();
    say(t('home.done', { time: clockTime(Date.now()) }));
  });
}
/* Communications window: every exchange with the bridge and with tado°, most recent first, refreshed while it is open.
   The main process holds them; a row's content is asked for when it is opened. Reading the list costs no request. */
const TRAFFIC_MS = 2000;
let trafficTimer = null;
const TRAFFIC_OPERATIONS = ['accessories', 'discover', 'event', 'pair', 'read', 'subscribe', 'TLS', 'unpair', 'write'];
const trafficTime = at => new Date(at).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function trafficRow(entry) {
  const row = node('details', undefined, 'traffic-row');
  row.dataset.id = String(entry.id);
  row.dataset.channel = entry.channel;
  const line = node('summary');
  const time = node('time', trafficTime(entry.at));
  time.dateTime = new Date(entry.at).toISOString();
  const channel = node('span', entry.channel === 'homekit' ? 'HomeKit' : 'Cloud', 'pill');
  channel.dataset.tone = entry.channel === 'homekit' ? 'local' : 'cloud';
  const what = node('span', undefined, 'traffic-what');
  what.append(node('strong', (entry.incoming ? '← ' : '→ ')
    + (TRAFFIC_OPERATIONS.includes(entry.operation) ? t('traffic.op.' + entry.operation) : entry.operation)), node('span', entry.target));
  line.append(time, channel, what, node('span', '', 'traffic-quota'), node('span', '', 'traffic-result'));
  row.append(line);
  row.addEventListener('toggle', () => { if (row.open) void showTrafficDetail(row); });
  return row;
}
// What a cloud exchange used of the daily quota; "≈" when tado° did not let it be measured.
function trafficQuota({ used, estimated, others, remaining, limit }) {
  return [t('traffic.quota', { used: (estimated ? '≈ ' : '') + used }), others ? t('traffic.others', { n: others }) : null,
    remaining === null ? null : t('traffic.left', { left: remaining + (limit ? ' / ' + limit : '') })].filter(Boolean).join(' · ');
}
async function showTrafficDetail(row) {
  let detail = null;
  try { detail = await call('trafficDetail', Number(row.dataset.id)); } catch { /* cleared meanwhile */ }
  const parts = [['traffic.sent', detail?.sent], ['traffic.received', detail?.received]].filter(([, text]) => text)
    .flatMap(([key, text]) => [node('p', t(key), 'traffic-part'), node('pre', text)]);
  row.replaceChildren(row.querySelector('summary'), ...(parts.length ? parts : [node('p', t('traffic.empty'), 'hint')]));
}
function drawTraffic(entries) {
  const list = $('traffic-list'), filter = $('traffic-filter').value;
  const known = new Map([...list.querySelectorAll('.traffic-row')].map(row => [Number(row.dataset.id), row]));
  // Reading further down: the new rows on top must not move what is being read.
  const top = list.scrollTop, height = list.scrollHeight;
  let newer = null;
  for (const entry of entries) {
    const row = known.get(entry.id) ?? trafficRow(entry);
    known.delete(entry.id);
    const state = entry.ok === null ? 'pending' : entry.ok ? 'ok' : 'failed';
    if (row.dataset.state !== state) {
      row.dataset.state = state;
      row.querySelector('.traffic-result').textContent = entry.ok === null ? t('traffic.pending')
        : [entry.status ?? (entry.ok ? 'OK' : null), entry.ok ? null : entry.error ?? t('traffic.failed'), entry.incoming ? null : entry.ms + ' ms']
          .filter(Boolean).join(' · ');
      if (entry.quota) {
        const quota = row.querySelector('.traffic-quota');
        quota.textContent = trafficQuota(entry.quota);
        quota.classList.toggle('used', entry.quota.used > 0);
        quota.title = entry.quota.others ? t('traffic.othersTitle') : entry.quota.estimated ? t('traffic.estimatedTitle') : '';
      }
      if (row.open) void showTrafficDetail(row);
    }
    if (!row.isConnected) { if (newer) newer.after(row); else list.prepend(row); }
    newer = row;
  }
  for (const row of known.values()) row.remove();
  if (top > 0) list.scrollTop = top + list.scrollHeight - height;
  list.dataset.filter = filter;
  const used = entries.reduce((sum, e) => sum + (e.quota?.used ?? 0), 0);
  $('traffic-count').textContent = t('traffic.count', { n: entries.filter(e => filter === 'all' || e.channel === filter).length })
    + (filter === 'homekit' ? '' : ' · ' + t('traffic.total', { used: (entries.some(e => e.quota?.estimated) ? '≈ ' : '') + used }));
}
async function loadTraffic() {
  clearTimeout(trafficTimer);
  try { const entries = await call('traffic'); if ($('traffic').open) drawTraffic(entries); } catch { /* informative only */ }
  clearTimeout(trafficTimer);
  if ($('traffic').open) trafficTimer = setTimeout(loadTraffic, TRAFFIC_MS);
}
$('traffic-open').addEventListener('click', () => { $('traffic-list').replaceChildren(); $('traffic').showModal(); void loadTraffic(); });
$('traffic-filter').addEventListener('change', () => { $('traffic-list').scrollTop = 0; void loadTraffic(); });
$('traffic').addEventListener('close', () => { clearTimeout(trafficTimer); $('traffic-list').replaceChildren(); });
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

let deviceExpiry = null;
const showDeviceExpiry = () => { $('device-expiry').textContent = deviceExpiry === null ? '' : t('device.expiry', { minutes: deviceExpiry }); };
async function deviceLogin() {
  say(t('login.askingCode'));
  const info = await call('deviceStart');
  $('device-code').textContent = info.userCode;
  $('device-url').textContent = info.verificationUriComplete;
  deviceExpiry = Math.round(info.expiresIn / 60); showDeviceExpiry();
  $('device-panel').hidden = false; $('login-method').hidden = true;
  say(t('login.waiting'));
  try { return await call('deviceWait', $('remember').checked); }
  finally {
    $('device-panel').hidden = true;
    $('device-url').textContent = '';
    $('login-method').hidden = false;
  }
}
// The session shown in the status bar (null: signed out).
let sessionShown = null;
const showAuthMethod = () => {
  const session = sessionShown;
  $('auth-method').textContent = !session ? '' : session.method === 'local' ? (session.outage ? t('status.localOutage') : t('status.local'))
    : session.method === 'web' ? t('status.web') : t('status.device');
};
function connected(session) {
  localMode = session.method === 'local';
  autopilotOpened = false;
  sessionShown = { method: session.method, outage: !!session.outage };
  showAuthMethod();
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
  else { say(t('login.window')); session = await call('login', $('remember').checked); }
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
  // Kept in data-i18n / data-i18n-attr: a change of language writes them again.
  $('local-start').dataset.i18n = inCloud ? 'local.startNow' : 'local.start';
  $('local-start').textContent = t($('local-start').dataset.i18n);
  if (inCloud) { $('local-start').dataset.i18nAttr = 'title:local.startTitle'; $('local-start').title = t('local.startTitle'); }
  else { delete $('local-start').dataset.i18nAttr; $('local-start').title = ''; }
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
let localShown = null;
function renderLocal(status) { keepScroll(() => drawLocal(status)); }
function drawLocal(status) {
  localShown = status;
  $('local-panel').hidden = false;
  $('local-pair').hidden = status.paired; $('local-ready').hidden = !status.paired;
  let text;
  if (status.problem) text = message(status.problem) || t('local.unusable');
  else if (!status.available) text = message('LOCAL_STORAGE_UNAVAILABLE');
  else if (!status.paired) text = t('local.notPaired');
  else {
    const rooms = status.homes.reduce((n, h) => n + h.rooms, 0);
    text = t('local.paired', { bridge: status.bridge })
      + (status.mappedAt ? t('local.known', { n: rooms, date: new Date(status.mappedAt).toLocaleString(locale()) })
        : t('local.namesUnknown'));
  }
  if (status.problem) { $('local-pair').hidden = true; $('local-ready').hidden = false; $('local-start').hidden = true; }
  else $('local-start').hidden = false;
  $('local-state').textContent = text;
}
function closeLocal() { $('local-panel').hidden = true; $('login-method').hidden = false; }
$('local-close').addEventListener('click', closeLocal);
function showBridges() {
  const chosen = $('local-bridges').value;
  $('local-bridges').replaceChildren(...bridges.map(b => {
    const option = node('option', `${b.name || b.id}${b.model ? ' · ' + b.model : ''}${b.availableToPair ? '' : t('local.alreadyPaired')}`);
    option.value = b.id;
    return option;
  }));
  if (chosen) $('local-bridges').value = chosen;
}
$('local-discover').addEventListener('click', () => run(async () => {
  say(t('local.searching'));
  bridges = await call('localDiscover');
  showBridges();
  say(bridges.length ? '' : t('local.noneFound'));
}));
$('local-do-pair').addEventListener('click', () => run(async () => {
  if (!$('local-pin').reportValidity()) return;
  const manual = $('local-manual').open && $('local-address').value.trim();
  const target = manual ? { address: $('local-address').value.trim(), port: $('local-port').valueAsNumber }
    : $('local-bridges').value;
  if (!target) { say(t('local.choose'), true); return; }
  say(t('local.pairing'));
  const result = await call('localPair', target, $('local-pin').value);
  $('local-pin').value = '';
  if (result.cancelled) { say(t('local.pairCancelled')); return; }
  await refreshLocal();
  say(localMode || $('local-panel').parentElement !== $('ap-bridge-slot') ? t('local.pairDone') : t('local.pairDoneCloud'));
}));
$('local-start').addEventListener('click', () => run(async () => {
  say(t('local.connecting'));
  const fromLogin = $('local-panel').parentElement !== $('ap-bridge-slot');
  connected(await call('localStart'));
  if (fromLogin) closeLocal();
  await loadHomes();
}));
$('local-forget').addEventListener('click', () => run(async () => {
  const result = await call('localForget');
  if (result.cancelled) return;
  await refreshLocal();
  say(result.removedOnBridge ? t('local.forgotten') : t('local.forgottenHere'), !result.removedOnBridge);
}));
// Cancelling clears the pending session in the main process; the waiting login then ends as cancelled.
$('device-cancel').addEventListener('click', () => { void window.tado.logout(); });
function signedOut() {
  mountLocal(false); $('local-panel').hidden = true;
  homes = []; rooms = []; activeHome = null; resetHistory(); showView(false); sessionShown = null; showAuthMethod();
  updatedAt = null; showUpdated();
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
    signedOut(); say(t('logout.done'));
  } catch (error) {
    if (at === epoch) say(message(error.message) || t('logout.failed'), true);
  } finally { if (at === epoch) { busy = false; lock(); } }
});
$('homes').addEventListener('change', () => run(async () => {
  activeHome = homes.find(home => home.id === Number($('homes').value)) ?? null;
  $('rooms').replaceChildren(); resetHistory();
  showGeneration();
  await refresh();
  if (!$('history').hidden) await loadHistory();
}));
$('refresh').addEventListener('click', () => run(async () => {
  if ($('history').hidden) await refresh();
  else { resetHistory(); await loadHistory(); }
}));

/* Local autopilot panel. Nothing here decides anything: the main process runs the autopilot and keeps
   its settings; this only shows them, the journal, and sends a closed set of setting changes. */
const REASONS = ['programme', 'absence', 'fenetre', 'hors-gel', 'seuils', 'manuel'];
const reasonName = reason => (REASONS.includes(reason) ? t('reason.' + reason) : reason);
// One line that says who drives the heating right now, shown on the panel's title.
function autopilotState(state) {
  const { settings } = state;
  if (state.outage) return ['local', state.driving ? t('ap.state.outageOn') : t('ap.state.outageOff')];
  if (localMode) return ['local', state.driving ? t('ap.state.localOn') : t('ap.state.localOff')];
  return settings.failover ? ['cloud', t('ap.state.relayOn')] : ['', t('ap.state.relayOff')];
}
// A setpoint sent by the autopilot: off, a temperature, or the thermostat's automatic mode.
const settingText = e => (e.power === 'OFF' ? t('room.programOff') : Number.isFinite(e.celsius) ? numeric(e.celsius) + ' °C' : t('room.automatic').toLowerCase());
function journalLine(e) {
  const item = node('li');
  const at = new Date(e.at);
  const time = node('time', at.toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
  time.dateTime = at.toISOString();
  item.append(time, node('span', `${e.name || t('room.name', { id: e.room })} → ` + settingText(e)
    + ` · ${reasonName(e.reason)}` + (e.ok ? '' : t('ap.failed', { error: message(e.error) || e.error }))));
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
  $('sb-local').title = tone === null ? '' : t('ap.localTitle', { label });
}
let autopilotOpened = false;
function renderAutopilot(state) { keepScroll(() => drawAutopilot(state), $('ap-journal')); }

// One kept room in the settings: what its range does. It is set on the room's card.
function rangeRow(homeId, { id, name, stuck }, generation) {
  const row = node('div', undefined, 'ap-range-row');
  row.dataset.room = id;
  const status = node('span', undefined, 'hint ap-range-status');
  status.setAttribute('role', 'status');
  row.append(node('strong', name), status);
  // A room that can no longer be controlled has no controls on its card.
  if (stuck) {
    const disable = node('button', t('ap.range.disable'));
    disable.type = 'button';
    disable.addEventListener('click', () => run(async () => {
      try {
        const result = await call('autopilotRange', homeId, id, null, generation);
        if (result.applied) say(t(localMode ? 'ap.range.removed' : 'ap.range.cloudRemoved', { room: name }));
      } finally { await loadAutopilot(); }
    }));
    row.append(disable);
  }
  return row;
}

function drawRanges(state) {
  pilotState = state ?? null;
  $('ap-ranges').hidden = !activeHome || !state;
  if ($('ap-ranges').hidden) return;
  const { id: homeId, generation } = activeHome;
  $('ap-range-cloud-hint').hidden = localMode;
  $('ap-range-cloud-hint').textContent = t(state.bridge ? 'ap.range.bridgeHint' : 'ap.range.cloudHint');
  const order = id => { const i = rooms.findIndex(room => room.id === id); return i < 0 ? Infinity : i; };
  const items = Object.keys(state.settings.ranges ?? {}).map(key => key.split(':').map(Number))
    .filter(([home, id]) => home === homeId && heldRange({ id }))
    .sort(([, a], [, b]) => (order(a) === order(b) ? a - b : order(a) - order(b)))
    .map(([, id]) => {
      const room = rooms.find(r => r.id === id);
      return { id, name: room ? roomName(room) : t('room.name', { id }), stuck: !room?.controllable };
    });
  const list = $('ap-range-rooms');
  // Only the status changes at a periodic refresh: the rows stay.
  const signature = JSON.stringify([homeId, generation, localMode, lang, items]);
  if (list.dataset.signature !== signature) {
    list.dataset.signature = signature;
    list.replaceChildren(...items.map(item => rangeRow(homeId, item, generation)));
    if (!items.length) list.append(node('p', t('ap.range.none'), 'hint'));
  }
  for (const row of list.querySelectorAll('.ap-range-row')) {
    const range = heldRange({ id: Number(row.dataset.room) });
    const label = t('ap.range.status', { min: numeric(range.min), max: numeric(range.max), phase: t('ap.range.' + range.phase) })
      + (range.until ? ' ·' + t('room.until', { time: whenTime(range.until) }) : '');
    const status = row.querySelector('.ap-range-status');
    if (status.textContent !== label) status.textContent = label;
  }
  showProgramState();
  // The cards follow; an open one keeps what the user set.
  for (const room of rooms) {
    const card = $('rooms').querySelector(`article[data-room="${room.id}"]`);
    if (!card) continue;
    // The slot in force, sent since the last reading.
    const slot = runningSlot(room);
    if (slot) Object.assign(room, { manual: true, power: slot.power, until: slot.until, ...(slot.power === 'ON' ? { target: slot.celsius } : {}) });
    showState(card, room);
    if (card.classList.contains('flipped')) card.showHold?.(); else card.resetHold?.();
  }
}

function drawAutopilot(state) {
  const { settings } = state;
  $('ap-failover').checked = settings.failover;
  $('ap-enabled').checked = settings.enabled;
  $('ap-away').checked = settings.away; $('ap-window').checked = settings.openWindow;
  $('ap-safety').checked = settings.safetySetpoint !== false;
  if (document.activeElement !== $('ap-away-celsius')) $('ap-away-celsius').value = String(settings.awayCelsius);
  // Away and open window apply whenever the autopilot may drive: chosen local mode or a cut with relay on.
  const usable = localMode ? state.driving : settings.failover;
  for (const id of ['ap-away', 'ap-away-celsius', 'ap-window']) $(id).dataset.blocked = String(!usable);
  $('ap-rules-hint').textContent = localMode ? (usable ? t('ap.rulesLocal') : t('ap.rulesLocalOff'))
    : (usable ? t('ap.rulesCloud') : t('ap.rulesCloudOff'));
  showLocalState(...(!localMode && state.cloud?.running ? ['cloud', t('ap.state.cloudRanges')] : autopilotState(state)));
  // Open by default where it matters (local mode, cut); the user's own choice is kept afterwards.
  if (!autopilotOpened) { $('autopilot').open = localMode || !!state.outage; autopilotOpened = true; }
  const pilot = localMode ? state : state.cloud;
  $('ap-status').textContent = [
    pilot?.running ? (pilot.lastRun ? t('ap.lastRun', { time: clockTime(pilot.lastRun) }) : t('ap.firstRun')) : t('ap.stopped'),
    pilot?.error ? t('ap.error', { error: message(pilot.error) || pilot.error }) : '',
    state.windows?.length ? t('ap.windows', { n: state.windows.length }) : '',
    state.journal?.length ? t('ap.actions', { n: state.journal.length }) : '',
  ].filter(Boolean).join(' · ');
  $('ap-journal').replaceChildren(...(state.journal ?? []).map(journalLine));
  if (!state.journal?.length) $('ap-journal').append(node('li', t('ap.noAction'), 'empty'));
  drawRanges(pilot);
  lock();
}
async function loadAutopilot() {
  const show = localMode || !!activeHome;
  $('autopilot').hidden = !show;
  if (!activeHome) $('ap-ranges').hidden = true;
  if (!show) { pilotState = null; showLocalState(null); return; }
  let paired = localMode;
  const showBridge = !localMode && activeHome?.generation === 'CLASSIC';
  $('ap-bridge').hidden = !showBridge;
  if (showBridge) {
    mountLocal(true);
    try {
      const status = await call('localStatus');
      renderLocal(status);
      paired = status.paired && !status.problem;
    } catch { paired = false; }
  }
  for (const id of ['ap-relay', 'ap-rules']) $(id).hidden = !paired;
  try {
    const state = await call('autopilot');
    $('ap-startup').hidden = !paired && !state.cloud?.running;
    renderAutopilot(state);
    if (!paired && !state.cloud?.running) showLocalState('cloud', t('ap.state.cloud'));
  } catch { /* informative only */ }
  if (!$('ap-startup').hidden) {
    try { $('ap-autostart').checked = (await call('background')).autostart; } catch { /* informative only */ }
  }
}
function setAutopilot(patch) {
  run(async () => {
    const state = await call('autopilotSet', patch);
    if (state.cancelled) say(t('ap.notEnabled'));
    renderAutopilot(await call('autopilot'));
  });
}
$('ap-enabled').addEventListener('change', () => setAutopilot({ enabled: $('ap-enabled').checked }));
$('ap-autostart').addEventListener('change', () => run(async () => {
  const { autostart } = await call('backgroundSet', $('ap-autostart').checked);
  $('ap-autostart').checked = autostart;
  say(autostart ? t('ap.autostartOn') : t('ap.autostartOff'));
}));
$('ap-failover').addEventListener('change', () => setAutopilot({ failover: $('ap-failover').checked }));
$('ap-away').addEventListener('change', () => setAutopilot({ away: $('ap-away').checked }));
$('ap-window').addEventListener('change', () => setAutopilot({ openWindow: $('ap-window').checked }));
$('ap-safety').addEventListener('change', () => setAutopilot({ safetySetpoint: $('ap-safety').checked }));
$('ap-away-celsius').addEventListener('change', () => {
  if ($('ap-away-celsius').reportValidity()) setAutopilot({ awayCelsius: $('ap-away-celsius').valueAsNumber });
});
// In local mode nothing costs quota: the room view and the journal follow the autopilot every minute.
setInterval(() => {
  if (!localMode || busy || !activeHome) return;
  // Never redraw the cards under a setpoint being typed.
  if ($('history').hidden && !$('rooms').contains(document.activeElement) && !openCard()) run(refresh);
  else void loadAutopilot();
}, 60000);

/* Internet cut and return. The main process switches modes; this page follows its notices. */
async function updateBanner() {
  let state = null;
  try { state = await call('connectivity'); } catch { /* informative only */ }
  const banner = $('outage-banner');
  banner.textContent = state?.outage ? t('banner.outage', { time: clockTime(state.outage.since) }) : '';
  banner.hidden = !banner.textContent;
}
window.tado.onEvent(type => {
  if (type === 'cloud-range') { if (!localMode && activeHome) void loadAutopilot(); return; }
  if (type === 'live') { void pullLive(); return; }
  if (type === 'outage') {
    run(async () => {
      connected({ method: 'local', outage: true });
      await loadHomes();
      say(t('event.outage'), true);
    });
  } else if (type === 'online') {
    run(async () => {
      const session = await call('status');
      delete $('outage-banner').dataset.login;
      connected(session);
      await loadHomes();
      say(t('event.online'));
    });
  } else if (type === 'online-login') {
    // Tado° Manager drove the heating without a tado° session: back on the cloud, signing in shows the reconciliation.
    signedOut();
    say(t('event.onlineLogin'));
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
  const when = ms => new Date(ms).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
  $('reconcile-intro').textContent = t('reconcile.intro', { outage: data.cause === 'outage', since: when(data.since),
    until: data.until ? when(data.until) : null, n: reconcileItems.length });
  $('reconcile-rooms').replaceChildren(...reconcileItems.map(item => {
    const li = node('li');
    const last = item.last;
    const choices = node('div', '', 'choices');
    li.append(node('span', item.name || t('room.name', { id: item.room }), 'rec-room'),
      node('span', t('reconcile.detail', { setting: settingText(last), reason: reasonName(last.reason), when: when(last.at),
        n: item.count, failed: item.failed }), 'rec-detail'), choices);
    const cloudRoom = activeHome && item.home === activeHome.id ? rooms.find(r => r.id === item.room && r.controllable) : null;
    const done = key => { li.className = 'done'; choices.replaceChildren(node('span', t(key))); li.dataset.done = key; finish(); };
    if (cloudRoom) {
      const back = node('button', t('reconcile.back'), 'primary');
      back.addEventListener('click', () => run(async () => {
        const result = await call('command', activeHome.id, activeHome.generation, item.room, { action: 'resume' });
        if (!result.cancelled) done('reconcile.restored');
      }));
      choices.append(back);
    } else choices.append(node('span', t('reconcile.absent'), 'hint'));
    const keep = node('button', t('reconcile.keep'));
    keep.addEventListener('click', () => done('reconcile.kept'));
    choices.append(keep);
    return li;
  }));
  lock();
}
function finish() {
  if ([...$('reconcile-rooms').children].every(li => li.className === 'done')) {
    run(async () => { await call('reconcileDone'); $('reconcile').hidden = true; say(t('reconcile.finished')); });
  }
}
$('reconcile-done').addEventListener('click', () => run(async () => {
  await call('reconcileDone'); $('reconcile').hidden = true; say(t('reconcile.finished'));
}));

/* Theme: system, light or dark, kept by the main process. Usable at any time, even during an operation. The page
   itself follows prefers-color-scheme, which the main process sets from this choice. */
const THEMES = ['system', 'light', 'dark'];
const NEXT_THEME = { system: 'light', light: 'dark', dark: 'system' };
function showTheme(theme) {
  if (!THEMES.includes(theme)) theme = 'system';
  const button = $('theme');
  button.dataset.theme = theme;
  const label = t('theme.tip', { current: t('theme.' + theme), next: t('theme.' + NEXT_THEME[theme]) });
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
}
showTheme('system');
(async () => {
  try { showTheme((await call('theme')).theme); } catch { /* "system" stays shown */ }
})();
$('theme').addEventListener('click', async () => {
  const wanted = NEXT_THEME[$('theme').dataset.theme] ?? 'system';
  try { showTheme((await call('themeSet', wanted)).theme); }
  catch (error) {
    if (error.message !== 'STALE') say(errorText(error), true);
    try { showTheme((await call('theme')).theme); } catch { /* keep the shown choice */ }
  }
});

/* Interface language: English or French (renderer/i18n.js), kept by the main process, which writes the tray menu,
   the notifications and the dialogs in the same language. Usable at any time, even during an operation. */
const NEXT_LANGUAGE = { en: 'fr', fr: 'en' };
function showLanguage() {
  const button = $('language');
  button.dataset.language = lang;
  button.querySelector('span').textContent = lang.toUpperCase();
  const label = t('language.tip', { current: LANGUAGES[lang], next: LANGUAGES[NEXT_LANGUAGE[lang]] });
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
}
/* After a change of language, what the page built from data is written again (static text: applyI18n). Nothing is
   read from tado°: only what the page already holds, or the main process's local state. The line of the last message
   stays as it was; an open room card keeps its form (the cards follow the next reading). */
function relabel() {
  showLanguage();
  showTheme($('theme').dataset.theme);
  showWide(document.body.classList.contains('wide'));
  showUpdated(); showGeneration(); showAuthMethod(); showDeviceExpiry(); showLive(...liveShown);
  if (bridges.length) showBridges();
  if (rooms.length && !openCard()) renderRooms();
  if (historyData) renderHistory();
  showHistoryProblem();
  renderQuota(); void updateCosts();
  if (programFor) drawProgram();
  if (localShown && !$('local-panel').hidden) renderLocal(localShown);
  if (sessionShown) { void loadAutopilot(); void updateCopy(); }
  void updateBanner();
  if (!$('reconcile').hidden) {
    // The rooms already settled stay settled.
    const settled = [...$('reconcile-rooms').children].map(li => li.dataset.done);
    void loadReconcile().then(() => [...$('reconcile-rooms').children].forEach((li, i) => {
      if (!settled[i]) return;
      li.className = 'done'; li.dataset.done = settled[i];
      li.querySelector('.choices').replaceChildren(node('span', t(settled[i])));
    }));
  }
}
showLanguage();
(async () => {
  try { if (setLanguage((await call('language')).language)) relabel(); } catch { /* the cached choice stays */ }
})();
$('language').addEventListener('click', async () => {
  try { if (setLanguage((await call('languageSet', NEXT_LANGUAGE[lang])).language)) relabel(); }
  catch (error) { if (error.message !== 'STALE') say(errorText(error), true); }
});

/* Wide view: the page takes the whole window width (kept in this browser profile). The history redraws its charts
   on resize, so a resize event lets it lay them out for the new width. */
const WIDE_KEY = 'tadomngr.wide';
function showWide(wide) {
  document.body.classList.toggle('wide', wide);
  const button = $('wide');
  button.setAttribute('aria-pressed', String(wide));
  const label = wide ? t('wide.off') : t('wide.on');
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
      $('remember-hint').dataset.i18n = 'remember.unavailable';
      $('remember-hint').textContent = t('remember.unavailable');
    }
  } catch { /* informative only */ }
  const session = await call('startup');
  if (session.bridgeUnreachable) say(t('startup.unreachable'), true);
  if (session.expired) say(t('startup.expired'), true);
  if (!session.connected) return;
  connected(session);
  $('welcome').hidden = true;
  if (session.offline) {
    say(t('startup.offline'), true);
    $('retry-homes').hidden = false;
    return;
  }
  await loadHomes();
  if (session.outage) say(t('startup.outage'), true);
});
setInterval(() => { void updateBanner(); }, 60000);
/* Homes not read (no network at start-up, or the machine went to sleep meanwhile): the button tries again, and so do
   the return of the network and the window being shown. No timer: each try costs a request on the tado° quota. */
const retryHomes = () => { if (!$('retry-homes').hidden && !busy) run(loadHomes); };
$('retry-homes').addEventListener('click', () => run(loadHomes));
// Right after the network comes back, the name resolution may not be ready yet.
window.addEventListener('online', () => setTimeout(retryHomes, 3000));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryHomes(); });
