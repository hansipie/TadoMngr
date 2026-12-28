/* README screenshots: the real pages (renderer/), in Electron, on an invented home. No tado° account, no network, no
   data folder: the demo preload answers every call with the data below. Run: npm run screenshots
   Writes docs/screenshots/*.png (light and dark themes). */
import { app, BrowserWindow, ipcMain, nativeTheme } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { controls } from '../../src/settings.mjs';
import { CURVE_HOURS, curveSpan, curves, summary } from '../../src/dashboard.mjs';
import { activeRoomSlot, nextSlotChange } from '../../src/room-program.mjs';
import { translator } from '../../src/i18n.mjs';

// The home's time zone is shown: an invented one, not that of the computer taking the screenshots.
process.env.TZ = 'Europe/Berlin';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');
const out = path.join(root, 'docs/screenshots');
const M = 60000, H = 60 * M;
// The clock too, here and in the pages (see preload.cjs): the last weekday at 17:44, inside the living room's evening slot, whatever the time
// of the run.
const clockShift = (() => {
  const real = Date.now(), at = new Date(real);
  at.setHours(17, 44, 0, 0);
  while (at.getTime() > real || at.getDay() % 6 === 0) at.setDate(at.getDate() - 1);
  return at.getTime() - real;
})();
function shiftClock(shift) {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  };
}
shiftClock(clockShift);
const NOW = Date.now();

// A separate, throw-away profile: nothing of the installed Tado° Manager is read or written.
app.setPath('userData', path.join(app.getPath('temp'), 'tadomngr-screenshots'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('lang', 'en-GB');

/* The demo home. tado° programme: 17 °C at night, the room's day setpoint from 6:30 to 22:30. `slots`: the room's
   Tado° Manager schedule, over it. `kept`: a temperature kept within a margin, set by hand. */
const heating = controls('HEATING', { type: 'HEATING', temperatures: { celsius: { min: 5, max: 25, step: 0.1 } } });
const device = (serial, type, leader, over = {}) => ({ serial, type, firmware: '215.1', battery: 'NORMAL', connected: true,
  lastSeen: NOW - 3 * M, leader, ui: leader, childLock: false, mounted: 'CALIBRATED', identify: true, ...over });
const ROOMS = [
  { id: 1, name: 'Living room', day: 19, base: 18.2, current: 20.4, humidity: 47, heatingPower: 38,
    slots: [
      { days: [1, 2, 3, 4, 5], start: '06:00', end: '08:30', celsius: 20, delta: 0.5 },
      { days: [1, 2, 3, 4, 5], start: '17:00', end: '22:30', celsius: 21, delta: 0.5 },
      { days: [0, 6], start: '08:00', end: '23:30', celsius: 21, delta: null },
    ],
    devices: [device('RU2400000001', 'RU02', true), device('VA2400000001', 'VA02', false), device('VA2400000002', 'VA02', false)] },
  { id: 2, name: 'Kitchen', day: 19, base: 18.6, current: 19.3, humidity: 54, heatingPower: 0,
    devices: [device('VA2400000003', 'VA02', true)] },
  { id: 3, name: 'Bedroom', day: 18, base: 17.2, current: 17.6, humidity: 51, heatingPower: 0, manual: true, target: 16,
    until: NOW + 2 * H + 20 * M, devices: [device('VA2400000004', 'VA02', true, { battery: 'LOW' })] },
  { id: 4, name: 'Office', day: 19, base: 18.4, current: 20.1, humidity: 44, heatingPower: 72, kept: { celsius: 20.5, delta: 0.5 },
    devices: [device('VA2400000005', 'VA02', true)] },
  { id: 5, name: 'Bathroom', day: 22, base: 19.5, current: 21.6, humidity: 63, heatingPower: 15,
    devices: [device('VA2400000006', 'VA02', true)] },
  { id: 6, name: 'Guest room', day: 17, base: 15.8, current: 16.1, humidity: 50, heatingPower: 0, power: 'OFF', manual: true,
    until: null, devices: [device('VA2400000007', 'VA02', true)] },
];
const HOME = { id: 1234567, name: 'Demo home', generation: 'CLASSIC' };
const dayStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const at = (t, hours, minutes = 0) => dayStart(t) + hours * H + minutes * M;
const timeZone = process.env.TZ;
const programOf = room => (room.slots ? { timeZone, slots: room.slots } : null);
// The thresholds that apply to the room at a moment, if any.
const thresholds = (room, t) => {
  const { celsius, delta } = activeRoomSlot(programOf(room), t) ?? room.kept ?? {};
  return delta ? { min: celsius - delta, max: celsius + delta } : null;
};
const setpointAt = (room, t) => {
  if (room.power === 'OFF') return null;
  const slot = activeRoomSlot(programOf(room), t);
  if (slot) return slot.celsius;
  if (room.manual && t > NOW - 50 * M) return room.target ?? null;
  const d = new Date(t), minutes = d.getHours() * 60 + d.getMinutes();
  return minutes >= 6 * 60 + 30 && minutes < 22 * 60 + 30 ? room.day : 17;
};
const nextBlockAt = () => { const d = new Date(NOW); const m = d.getHours() * 60 + d.getMinutes();
  return m < 390 ? at(NOW, 6, 30) : m < 1350 ? at(NOW, 22, 30) : at(NOW + 24 * H, 6, 30); };

function snapshot() {
  return ROOMS.map(r => ({ id: r.id, name: r.name, type: 'HEATING', online: true, current: r.current, humidity: r.humidity,
    target: r.power === 'OFF' ? null : r.manual ? r.target : thresholds(r, NOW)?.max ?? setpointAt(r, NOW), power: r.power ?? 'ON',
    heatingPower: r.heatingPower, nextBlockAt: nextBlockAt(), manual: !!r.manual, until: r.until ?? null,
    scale: heating.scale, controls: heating, devices: r.devices, away: false, controllable: true }));
}

/* A day of the room, shaped like a tado° day report: the temperature follows the setpoint slowly, heating while it
   is below; small deterministic ripples so the curves look measured. */
function dayReport(room, date) {
  const from = dayStart(date), to = from + 24 * H, end = Math.min(to, NOW);
  const temperature = [], humidity = [], target = [], heat = [], ranges = [];
  let t = from, temp = room.base, warming = true;
  while (t < end) {
    const band = thresholds(room, t);
    // Within a range: the upper threshold is sent while heating, the safety setpoint below the lower one otherwise.
    if (band) warming = temp <= band.min || (warming && temp < band.max);
    const set = band ? (warming ? band.max : band.min - 0.5) : setpointAt(room, t);
    const wanted = set === null ? room.base - 1 : band && warming ? set + 0.5 : set;
    temp += (wanted - temp) * (temp < wanted ? 0.12 : 0.05) + Math.sin(t / (37 * M)) * 0.04;
    temperature.push([t, Math.round(temp * 10) / 10]);
    humidity.push([t, Math.round(room.humidity + Math.sin(t / (90 * M)) * 3)]);
    const level = set !== null && temp < set - 0.15 ? (set - temp > 1.2 ? 3 : set - temp > 0.5 ? 2 : 1) : 0;
    const stop = Math.min(t + 15 * M, end);
    target.push({ from: t, to: stop, value: set });
    const last = ranges.at(-1);
    if (band && last?.to === t && last.min === band.min && last.max === band.max) last.to = stop;
    else if (band) ranges.push({ from: t, to: stop, ...band });
    heat.push({ from: t, to: stop, value: level });
    t = stop;
  }
  const merge = list => list.reduce((acc, i) => {
    const last = acc.at(-1);
    if (last && last.value === i.value && last.to === i.from) last.to = i.to; else acc.push({ ...i });
    return acc;
  }, []);
  return { id: room.id, name: room.name, from, to, hoursInDay: 24, temperature, humidity, target: merge(target), ranges,
    heat: merge(heat).filter(i => i.value > 0), stripes: [{ from, to: end, value: 'HOME' }],
    connected: [{ from, to: end, value: true }] };
}
function weather(date) {
  const from = dayStart(date), to = from + 24 * H, end = Math.min(to, NOW);
  const condition = [{ from, to: from + 8 * H, value: { state: 'NIGHT_CLOUDY', celsius: 4 } },
    { from: from + 8 * H, to: from + 13 * H, value: { state: 'CLOUDY_PARTLY', celsius: 7 } },
    { from: from + 13 * H, to: from + 17 * H, value: { state: 'SUN', celsius: 9 } },
    { from: from + 17 * H, to, value: { state: 'NIGHT_CLEAR', celsius: 5 } }].filter(i => i.from < end)
    .map(i => ({ ...i, to: Math.min(i.to, end), forecast: false,
      value: { ...i.value, wind: i.value.celsius * 2, gust: i.value.celsius * 4, direction: 180 + i.value.celsius * 10 } }));
  return { place: { name: 'Demo town', latitude: 48.85, longitude: 2.35 }, error: null, condition, sunny: [{ from: from + 13 * H, to: Math.min(from + 17 * H, end), value: true }]
    .filter(i => i.to > i.from).map(i => ({ ...i, forecast: false, seconds: (i.to - i.from) / 1000 })) };
}

const quota = { remaining: 87, estimated: false, limit: 100, observedAt: NOW - 2 * M, blockedUntil: null, authBlockedUntil: null,
  reserve: 10, counts: { connexion: 1, pieces: 6, historique: 4, commandes: 2, autres: 0 }, total: 13, auth: 1 };
const key = room => `${HOME.id}:${room.id}`;
const perRoom = (wanted, value) => Object.fromEntries(ROOMS.filter(wanted).map(r => [key(r), value(r)]));
function pilot() {
  const held = r => !!r.kept, planned = r => !!r.slots, slot = r => activeRoomSlot(programOf(r), NOW);
  return { running: true, lastRun: NOW - M,
    settings: { ranges: perRoom(held, r => ({ generation: HOME.generation, ...thresholds(r, NOW) })),
      deltas: {}, programs: perRoom(planned, r => ({ generation: HOME.generation, ...programOf(r) })) },
    rangeStates: perRoom(held, () => 'heating'),
    programStates: perRoom(planned, r => (slot(r) ? 'running' : 'off')),
    programNext: perRoom(planned, r => nextSlotChange(programOf(r), NOW)),
    slots: perRoom(r => planned(r) && slot(r), r => ({ ...thresholds(r, NOW), until: nextSlotChange(programOf(r), NOW) })) };
}
const ANSWERS = {
  language: () => ({ language: 'en' }),
  autopilot: () => ({ settings: { failover: false, enabled: false, away: false, awayCelsius: 16, openWindow: false, safetySetpoint: true },
    driving: false, outage: false, windows: [], journal: [], cloud: pilot() }),
  roomProgramGet: (_home, _generation, id) => ({ slots: ROOMS.find(r => r.id === id)?.slots ?? [], timeZone }),
  schedule: (_home, _generation, id) => ({ timetable: 0, timeZone, readAt: NOW - M, blocks: [['00:00', '06:30', 17], ['06:30', '22:30', ROOMS.find(r => r.id === id).day], ['22:30', '00:00', 17]]
    .map(([start, end, celsius]) => ({ dayType: 'MONDAY_TO_SUNDAY', start, end, power: 'ON', celsius })) }),
  status: () => ({ connected: true, method: 'device' }),
  startup: () => ({ connected: true, method: 'device' }),
  quota: () => quota, setReserve: () => quota,
  estimate: () => ({ requests: 2, atLeast: false }),
  localStatus: () => ({ available: true, paired: false, problem: null, bridge: null, homes: [], mappedAt: null, connected: false }),
  live: () => ({ source: null, updatedAt: null, rooms: [] }),
  about: () => ({ version: app.getVersion(), credit: 'Demo' }),
  theme: () => ({ theme: nativeTheme.themeSource }),
  connectivity: () => ({ online: true, since: null, outage: false, mode: 'cloud' }),
  reconcile: () => ({ rooms: [] }),
  background: () => ({ autostart: false, tray: true, linux: true }),
  homes: () => [HOME],
  snapshot: () => snapshot(),
  weather: (_home, date) => weather(new Date(date + 'T12:00:00').getTime()),
  history: (_home, _generation, date) => ROOMS.map(r => dayReport(r, new Date(date + 'T12:00:00').getTime())),
  summary: () => {
    const reading = { homeId: HOME.id, generation: HOME.generation, name: HOME.name, mode: 'cloud', at: NOW - 4 * M, rooms: snapshot() };
    const to = NOW, from = to - CURVE_HOURS * H;
    const days = [...new Set([dayStart(from), dayStart(to)])];
    const local = days.map(day => ROOMS.map(r => dayReport(r, day)));
    const curveMap = curves({ rooms: reading.rooms, local, ranges: local.map(day => Object.fromEntries(day.map(r => [r.id, r.ranges]))), from, to });
    return summary({ reading, mode: 'cloud', status: translator('en')('tray.cloud'), quota, curveMap, span: curveSpan(curveMap, { from, to }), now: NOW, language: 'en' });
  },
};
ipcMain.handle('demo', (_event, action, ...args) => {
  const answer = ANSWERS[action];
  return answer ? { ok: true, value: answer(...args), quota } : { ok: false, error: { code: 'LOCAL_UNSUPPORTED' } };
});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(win, test, timeout = 10000) {
  const start = Date.now();
  while (!(await win.webContents.executeJavaScript(test))) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for ' + test);
    await pause(100);
  }
}
// The whole window, or only the element given by `selector` with a little of what surrounds it.
async function shoot(win, name, selector, margin = 0) {
  await pause(700);
  const area = selector && await win.webContents.executeJavaScript(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  const zoom = win.webContents.getZoomFactor();
  const image = await win.webContents.capturePage(area && { x: Math.floor(area.x * zoom) - margin, y: Math.floor(area.y * zoom) - margin,
    width: Math.ceil(area.width * zoom) + 2 * margin, height: Math.ceil(area.height * zoom) + 2 * margin });
  await writeFile(path.join(out, name), image.toPNG());
  console.log('wrote docs/screenshots/' + name);
}
function open(page, width, height) {
  const win = new BrowserWindow({ width, height, show: false, useContentSize: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), offscreen: true, contextIsolation: true, sandbox: true,
      additionalArguments: ['--clock-shift=' + clockShift] } });
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2 || process.env.DEMO_DEBUG) console.error('[page]', message); });
  void win.loadFile(path.join(root, 'renderer', page));
  return win;
}

// The windows are opened one after the other: the last one closed must not end the run.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await mkdir(out, { recursive: true });
  for (const theme of ['light', 'dark']) {
    nativeTheme.themeSource = theme;
    // At 72 %, a whole day fits in a window no taller than a common screen (a window is kept within it).
    const main = open('index.html', 1100, 1000);
    main.webContents.on('did-finish-load', () => main.webContents.setZoomFactor(0.72));
    await until(main, "document.querySelectorAll('#rooms .room').length > 0");
    // The wide view, smaller: both rows of rooms show whole.
    main.webContents.setZoomFactor(0.64);
    await main.webContents.executeJavaScript('showWide(true)');
    await shoot(main, `app-rooms-${theme}.png`);
    if (theme === 'light') {
      await main.webContents.executeJavaScript("document.querySelector('#rooms .room.controllable .front').click()");
      await shoot(main, 'app-setpoint.png');
      await main.webContents.executeJavaScript("document.querySelector('#rooms .room.controllable .front')?.closest('.room')?.querySelector('.back button.secondary, .back .close')?.click()");
    }
    main.webContents.setZoomFactor(0.72);
    await main.webContents.executeJavaScript("showWide(false); document.getElementById('tab-history').click()");
    // Yesterday: a whole day of curves.
    await main.webContents.executeJavaScript(`(() => { const d = new Date(Date.now() - 864e5);
      document.getElementById('day').value = d.toLocaleDateString('sv'); document.getElementById('history-load').click(); })()`);
    await until(main, "document.querySelectorAll('#history svg').length > 0");
    await shoot(main, `app-history-${theme}.png`);
    main.destroy();
    // One room's schedule, and the settings of a room kept within a margin, cropped. At 78 %, the schedule shows whole.
    const detail = open('index.html', 1180, 1000);
    detail.webContents.on('did-finish-load', () => detail.webContents.setZoomFactor(0.78));
    await until(detail, "document.querySelectorAll('#rooms .room').length > 0");
    if (theme === 'light') {
      await detail.webContents.executeJavaScript("document.querySelector('#rooms .room[data-room=\"4\"] .front').click(); document.querySelector('#rooms .room[data-room=\"4\"]').scrollIntoView({ block: 'center', behavior: 'instant' })");
      await shoot(detail, 'app-temperature-range.png', '#rooms .room[data-room="4"]', 8);
      await detail.webContents.executeJavaScript("document.querySelector('#rooms .room[data-room=\"4\"] .back button.cancel').click()");
    }
    await detail.webContents.executeJavaScript('void showProgram(rooms.find(r => r.id === 1))');
    await until(detail, "document.getElementById('room-program').open");
    await shoot(detail, `app-schedule-${theme}.png`, '#room-program', 12);
    detail.destroy();
    const dash = open('dashboard.html', 440, 760);
    try { await until(dash, "document.querySelectorAll('#dash-rooms .dash-room').length > 0"); }
    catch (error) { console.error(await dash.webContents.executeJavaScript('document.body.innerText.slice(0, 400)')); throw error; }
    await shoot(dash, `dashboard-${theme}.png`);
    dash.destroy();
  }
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
