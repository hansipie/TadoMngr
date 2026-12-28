import { app, BrowserWindow, ipcMain, dialog, session, safeStorage, Tray, Menu, Notification, nativeImage, nativeTheme } from 'electron';
import os from 'node:os';
import { readFileSync, readlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Auth, OAUTH } from '../src/auth.mjs';
import { TadoClient } from '../src/client.mjs';
import { ProtocolError, Transport } from '../src/transport.mjs';
import { Quota } from '../src/quota.mjs';
import { HomeKitLink, localAddress, port as hapPort } from '../src/homekit.mjs';
import { PairingStore } from '../src/pairing-store.mjs';
import { SessionStore } from '../src/session-store.mjs';
import { LocalClient } from '../src/local.mjs';
import { Autopilot, SettingsFile, validateRoomRange, rangeAround, validDelta, liveRange, checkRoomProgram } from '../src/autopilot.mjs';
import { CloudRanges, LeaseFile } from '../src/cloud-ranges.mjs';
import { nextSlotChange } from '../src/room-program.mjs';
import { programFileName, readProgram, writeProgram } from '../src/program-file.mjs';
import { Journal } from '../src/journal.mjs';
import { Failover } from '../src/failover.mjs';
import { LocalPeriod, Monitor, PROBE_HOST, tlsProbe } from '../src/connectivity.mjs';
import { Traffic } from '../src/traffic.mjs';
import { CommLog } from '../src/comm-log.mjs';
import { LocalHistory } from '../src/local-history.mjs';
import { RangeHistory } from '../src/range-history.mjs';
import { PowerHistory } from '../src/power-history.mjs';
import { PlaceFile, WeatherHistory } from '../src/weather.mjs';
import { LiveFeed } from '../src/live.mjs';
import { localDate, reportDate } from '../src/client.mjs';
import { Autostart, HIDDEN_FLAG, trayBitmap } from '../src/background.mjs';
import { LEGACY, migrateLegacy } from '../src/migration.mjs';
import { ThemeFile, validTheme } from '../src/theme.mjs';
import { LanguageFile, languageOf, translator, validLanguage } from '../src/i18n.mjs';
import { CURVE_HOURS, DASHBOARD_FLAG, SETTLE_MS, curveSpan, curves, gaps, summary } from '../src/dashboard.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
// The windows' icon (Linux and Windows; macOS takes the application's). Drawn from build/icon.svg.
const windowIcon = path.join(directory, 'icon.png');
const ui = pathToFileURL(path.join(directory, '../renderer/index.html')).href;
const dashboardUi = pathToFileURL(path.join(directory, '../renderer/dashboard.html')).href;
const quota = new Quota();
// The exchanges shown in the Communications window: in memory only, without credentials.
const traffic = new Traffic();
const probe = () => traffic.probe(PROBE_HOST, () => tlsProbe());
const transport = new Transport({ quota, traffic });
const auth = new Auth(transport);
const client = new TadoClient(auth, transport);
let mainWindow, loginWindow, loginActive = false, busy = false;
// 'cloud' after a tado° login, 'local' when driving the bridge over HomeKit, null when signed out.
let store = null, local = null, journal = null, autopilot = null, localHistory = null, rangeHistory = null, powerHistory = null, live = null;
let cloudRanges = null, cloudJournal = null;
// Internet watch and current local period (for reconciliation).
let monitor = null, period = null, switching = false;
// Who drives the heating ('cloud', 'local' or nobody) and the internet cut in progress, if any.
const failover = new Failover({
  resources: () => { pairing(); return { local, autopilot, period, journal }; },
  cloudConnected: () => auth.connected,
});
failover.on('event', type => {
  if (type !== 'online') cloudRanges?.stop();
  notify(type);
  // Back on the cloud after a cut: the HomeKit session was closed with the local driving; reopen it read-only.
  if (type === 'online') void startLive();
  if (type === 'online-login') live?.stop();
});
// Background running: tray icon once a bridge is paired; closing the window then only hides it.
let tray = null, quitting = false;
// --dashboard (from a shortcut, or where the tray icon is not shown) opens the dashboard alone.
const startDashboard = process.argv.includes(DASHBOARD_FLAG);
const startHidden = process.argv.includes(HIDDEN_FLAG) || startDashboard;
const autostart = new Autostart({
  directory: path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart'),
  // An AppImage runs from a temporary mount: start the AppImage file itself, not the mounted executable.
  command: app.isPackaged ? [process.env.APPIMAGE || process.execPath, HIDDEN_FLAG] : [process.execPath, app.getAppPath(), HIDDEN_FLAG],
});
const link = new HomeKitLink({ traffic });
/* The keyring, through safeStorage's asynchronous API (the synchronous one is deprecated). Whether it is usable is
   asked once, as soon as the app is ready and before any store is read; on Linux, safeStorage falls back to a fixed
   key when no keyring is running: treat that as no encryption. Data written by the former synchronous calls is read
   back by the asynchronous ones. */
let keyring = false;
const probeKeyring = async () => {
  try {
    keyring = await safeStorage.isAsyncEncryptionAvailable()
      && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
  } catch { keyring = false; }
};
const cipher = {
  available: () => keyring,
  encrypt: text => safeStorage.encryptStringAsync(text),
  decrypt: async data => (await safeStorage.decryptStringAsync(data)).result,
};
/* "Stay signed in": the tado° refresh token, encrypted with the keyring. `remember` is the choice made at login
   (or implied by a session found at launch); every token tado° issues replaces the stored one. */
let sessions = null, remember = false;
const sessionStore = () => (sessions ??= new SessionStore({ file: path.join(app.getPath('userData'), 'tado-session.bin'), cipher }));
auth.onToken = token => {
  if (token === null) return sessionStore().remove();
  if (remember && sessionStore().available) return sessionStore().save(token);
  return undefined;
};
async function forgetSession() { remember = false; await sessionStore().remove().catch(() => {}); }
/* Interface theme: system (default), light or dark, kept between sessions. nativeTheme.themeSource drives the page's
   prefers-color-scheme, the native dialogs and the window frame alike. */
let themes = null;
const themeFile = () => (themes ??= new ThemeFile({ file: path.join(app.getPath('userData'), 'ui-settings.json') }));
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#141b1c' : '#f4f6f7');
async function setTheme(theme) {
  validTheme(theme);
  await themeFile().save(theme);
  nativeTheme.themeSource = theme;
  return { theme };
}
/* Interface language: English or French, the page's choice (renderer/i18n.js), kept between sessions. Without a
   choice, the system locale decides. The tray menu, the notifications, the native dialogs and the dashboard's summary
   follow it: t() gives their texts. */
let languages = null, language = 'en';
const languageFile = () => (languages ??= new LanguageFile({ file: path.join(app.getPath('userData'), 'ui-language.json') }));
const t = (key, params) => translator(language)(key, params);
async function loadLanguage() { language = (await languageFile().load()) ?? languageOf(app.getLocale()); }
async function setLanguage(value) {
  validLanguage(value);
  await languageFile().save(value);
  language = value;
  updateTray();
  dashboardChanged();
  return { language };
}

function pairing() {
  const data = app.getPath('userData');
  store ??= new PairingStore({ file: path.join(data, 'homekit-pairing.bin'), cipher });
  local ??= new LocalClient({ link, store });
  journal ??= new Journal({ file: path.join(data, 'local-journal.jsonl') });
  localHistory ??= new LocalHistory({ directory: path.join(data, 'local-history') });
  rangeHistory ??= new RangeHistory({ directory: path.join(data, 'range-history') });
  powerHistory ??= new PowerHistory({ directory: path.join(data, 'power-history') });
  autopilot ??= new Autopilot({ local, journal, history: localHistory, rangeHistory,
    settings: new SettingsFile({ file: path.join(data, 'local-autopilot.json') }) });
  cloudJournal ??= new Journal({ file: path.join(data, 'cloud-range-journal.jsonl') });
  cloudRanges ??= new CloudRanges({ client, quota, journal: cloudJournal, rangeHistory,
    settings: new SettingsFile({ file: path.join(data, 'cloud-ranges.json') }),
    leaseFile: new LeaseFile({ file: path.join(data, 'cloud-leases.json') }),
    connected: () => !quitting && failover.mode === 'cloud' && auth.connected,
    homeIds: () => auth.homeIds(), bridge: home => liveRooms(home) });
  period ??= new LocalPeriod({ file: path.join(data, 'local-period.json') });
  if (!live) {
    live = new LiveFeed({ link, local });
    // A notice without data: the page asks for the values it shows (closed IPC list).
    live.on('update', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tadomngr-event', 'live');
      recordLive();
      dashboardChanged();
    });
  }
  return { store, local };
}
const leaveLocal = () => failover.leaveLocal();

/* Real-time values in cloud mode: with a paired bridge, the HomeKit session is opened beside the tado° session,
   for reading only (commands still go through tado°). No quota is used. In local mode the session already exists. */
async function startLive() {
  if (failover.mode !== 'cloud') return;
  try { if (!(await pairing().store.load())) return; } catch { return; }
  await live.start();
}
// The values the page shows for a home, from the bridge, without any request.
function liveRooms(homeId) {
  if (!live || !local?.connected) return { source: null, updatedAt: null, rooms: [] };
  let rooms = [];
  try { rooms = local.liveRooms(homeId); } catch { /* home not linked to the bridge */ }
  return { ...live.status(), rooms };
}

/* Automatic switch. Only once a bridge is paired: the monitor probes the tado° host (TLS only, no quota).
   Internet cut while in cloud mode, with "failover" on: Tado° Manager opens the HomeKit session and the autopilot
   applies the copied programmes. Internet back: the cloud is the reference again; the local changes of the
   period are offered for reconciliation. The cloud session is kept in memory during the cut. */
const NOTICES = {
  outage: ['notice.outage.title', 'notice.outage.body'],
  online: ['notice.online.title', 'notice.online.body'],
  'online-login': ['notice.online.title', 'notice.onlineLogin.body'],
};
function notify(type) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tadomngr-event', type);
  updateTray();
  dashboardChanged();
  if (NOTICES[type] && Notification.isSupported()) {
    const [title, body] = NOTICES[type];
    const notice = new Notification({ title: t(title), body: t(body), silent: false });
    notice.on('click', showWindow);
    notice.show();
  }
}

function showWindow() {
  if (!mainWindow) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
}
// "About": the version is read from the application's own package.json (app.getVersion() gives Electron's
// version when started from another folder), the single place to change it.
const ABOUT = Object.freeze({ name: 'Tado° Manager', credit: 'ansicode' });
const VERSION = (() => {
  try { return String(JSON.parse(readFileSync(path.join(directory, '../package.json'), 'utf8')).version); }
  catch { return app.getVersion(); }
})();
const about = () => ({ ...ABOUT, version: VERSION });
function showAbout() {
  const { name, version, credit } = about();
  const options = { type: 'info', buttons: [t('button.close')], title: t('about.title', { name }),
    message: `${name} ${version}`, detail: t('about.detail', { credit }) };
  void (mainWindow && mainWindow.isVisible() ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
}
/* Dashboard (issue #6): a compact, read-only window opened from the tray menu or with --dashboard. It shows the last
   reading of the home the main window read, with the bridge's real-time values on top. Only the gaps of its curves
   are read from tado° (see fetchReports), the rest costs no quota. It has
   its own IPC channel, which only answers that window, with two actions (its summary, and opening the main window). */
let dashboardWindow = null, reading = null;
const settle = new Map();
function keepReading(homeId, generation, rooms) {
  if (!Array.isArray(rooms)) return;
  const name = failover.mode === 'local' ? local.homeName(homeId) : client.names(homeId, generation).home;
  reading = { homeId, generation, name, mode: failover.mode, at: Date.now(), rooms: structuredClone(rooms) };
  dashboardChanged();
}
function forgetReading() { reading = null; reports.clear(); reportTried.clear(); drawnCache = null; settle.clear(); dashboardChanged(); }
/* Curves for the dashboard. The bridge's values are recorded in the local history in cloud mode too (in local mode the
   autopilot records them, with its flags): the same file the local "Historique" reads. Where nothing was recorded
   (Tado° Manager closed, no bridge, bridge unreachable), tado°'s day reports fill the curves: those the main window
   loads are kept, and the dashboard reads the missing ones itself, sparingly. A past day is read once; today again only
   for a gap after the last report, at most once an hour; never into the quota's reserve, nor while another operation
   runs (it waits for the next round then). */
const REPORT_EVERY_MS = 3600000;
let prunedOn = null, drawnCache = null, reportsFetch = null;
const reports = new Map(); // date → { homeId, generation, rooms, at, complete }
const reportTried = new Map(); // `homeId:generation:date` → time of the last attempt
function recordLive() {
  if (failover.mode !== 'cloud' || reading?.generation !== 'CLASSIC' || !localHistory) return;
  const { source, rooms } = liveRooms(reading.homeId);
  if (!source || !rooms.length) return;
  void localHistory.record(reading.homeId, rooms).catch(() => {});
  // Old days are removed once a day (in local mode, the autopilot does it when it starts).
  const today = localDate(new Date());
  if (prunedOn !== today) { prunedOn = today; void localHistory.prune().catch(() => {}); }
}
/* The exact heating power, kept from every cloud reading of the rooms (a refresh, or a pass of the ranges and schedules):
   tado°'s day reports only give a level. No request is made for it. */
let powerPrunedOn = null;
client.onRooms = (homeId, rooms) => {
  pairing();
  void powerHistory.record(homeId, rooms).catch(() => {});
  const today = localDate(new Date());
  if (powerPrunedOn !== today) { powerPrunedOn = today; void powerHistory.prune().catch(() => {}); }
};
/* Outdoor weather (Open-Meteo), at the position tado° gives with each home's details. Read when the history is shown, and about every hour
   while Tado° Manager runs, so that the record on disk has no gap. No position, no request; never any tado° quota. */
let places = null, weatherHistory = null, weatherPrunedOn = null;
function weatherStores() {
  const data = app.getPath('userData');
  places ??= new PlaceFile({ file: path.join(data, 'weather-places.json') });
  weatherHistory ??= new WeatherHistory({ directory: path.join(data, 'weather-history'), transport });
  return { places, weatherHistory };
}
async function weatherDay(homeId, date) {
  const { places, weatherHistory } = weatherStores();
  const place = await places.get(homeId);
  return place ? { place, ...await weatherHistory.day(homeId, place, date) } : { place: null, error: null, condition: [], sunny: [] };
}
// The homes were just read from tado°: their positions are kept for the times without it.
async function keepPlaces(homes) {
  for (const { id } of homes) {
    const place = client.place(id);
    if (place) await weatherStores().places.set(id, place).catch(() => {});
  }
}
async function recordWeather() {
  if (!failover.mode) return;
  const now = new Date(), today = localDate(now);
  const yesterday = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  for (const id of Object.keys(await weatherStores().places.all())) {
    for (const date of [yesterday, today]) await weatherDay(Number(id), date).catch(() => {});
  }
  if (weatherPrunedOn !== today) { weatherPrunedOn = today; await weatherHistory.prune().catch(() => {}); }
}
// Only the days the dashboard's window can show are kept.
const shownDays = (now = Date.now()) => [...new Set([localDate(new Date(now - CURVE_HOURS * 3600000)), localDate(new Date(now))])];
function keepReport(homeId, generation, date, rooms, at = Date.now()) {
  if (failover.mode !== 'cloud' || !Array.isArray(rooms) || !shownDays(at).includes(date)) return;
  reports.set(date, { homeId, generation, rooms, at, complete: date < localDate(new Date(at)) });
  drawnCache = null;
}
function reportOf(date) {
  const kept = reports.get(date);
  return kept?.homeId === reading.homeId && kept.generation === reading.generation ? kept : null;
}
// The days whose report would fill a gap, and is due.
function reportsDue(holes, now = Date.now()) {
  return shownDays(now).filter(date => {
    const [y, m, d] = date.split('-').map(Number);
    const start = new Date(y, m - 1, d).getTime(), end = new Date(y, m - 1, d + 1).getTime();
    const kept = reportOf(date);
    // A report covers its day up to when it was read (a past day's, the whole day).
    const after = kept ? (kept.complete ? end : kept.at) : start;
    if (!holes.some(h => h.from < end && h.to > start && h.to > after + 5 * 60000)) return false;
    return now - (reportTried.get(`${reading.homeId}:${reading.generation}:${date}`) ?? 0) >= REPORT_EVERY_MS;
  });
}
async function fetchReports(homeId, generation, dates) {
  if (failover.mode !== 'cloud' || !auth.connected || busy || loginActive) return;
  busy = true;
  quota.begin(KIND.history);
  let read = false;
  try {
    for (const date of dates) {
      reportTried.set(`${homeId}:${generation}:${date}`, Date.now());
      // A read that would eat into the reserve kept for commands is left for later (no dialog from the dashboard).
      if (quota.check(client.cost('history', [homeId, generation, date])).reserve) break;
      keepReport(homeId, generation, date, await client.history(homeId, generation, date));
      read = true;
    }
  } catch (error) {
    if (error instanceof ProtocolError) monitor?.report(error.code);
  } finally { busy = false; quota.end(); }
  if (read) dashboardChanged();
}
/* The thresholds and the heating power recorded for a day, added to each room of a day's history (tado°'s report or the
   local one) as `ranges` and `power`. Kept out of the cached reports: they come from Tado° Manager's own record. */
async function rangeDays(homeId, days) {
  try { pairing(); return await Promise.all(days.map(day => rangeHistory.day(homeId, day))); } catch { return days.map(() => ({})); }
}
async function powerDay(homeId, day) {
  try { pairing(); return await powerHistory.day(homeId, day); } catch { return {}; }
}
async function withRecords(homeId, date, rooms) {
  if (!Array.isArray(rooms)) return rooms;
  const [[ranges], power] = await Promise.all([rangeDays(homeId, [date]), powerDay(homeId, date)]);
  return rooms.map(room => ({ ...room, ranges: ranges[room.id] ?? [], power: power[room.id] ?? [] }));
}
// The files are read again at most once a minute, or when the reading or a report changes.
async function dashboardCurves() {
  const kept = shownDays().map(date => `${date}@${reportOf(date)?.at ?? ''}`).join(',');
  const key = `${reading.homeId}:${reading.at}:${kept}`;
  if (drawnCache?.key === key && Date.now() - drawnCache.at < 60000) return drawnCache.value;
  const to = Date.now(), from = to - CURVE_HOURS * 3600000;
  const days = shownDays(to);
  for (const date of reports.keys()) if (!days.includes(date)) reports.delete(date);
  let local = [];
  try { pairing(); local = await Promise.all(days.map(day => localHistory.day(reading.homeId, day, reading.rooms))); }
  catch { /* no recorded history */ }
  const cloud = days.map(date => reportOf(date)?.rooms ?? []);
  const ranges = await rangeDays(reading.homeId, days);
  const curveMap = curves({ rooms: reading.rooms, local, cloud, ranges, from, to });
  const value = { curveMap, span: curveSpan(curveMap, { from, to }) };
  drawnCache = { key, at: to, value };
  // tado° has a report for the heating rooms only.
  if (failover.mode === 'cloud' && !reportsFetch) {
    const due = reportsDue(gaps({ rooms: reading.rooms.filter(r => r.type === 'HEATING'), local, from, to }), to);
    if (due.length) {
      reportsFetch = fetchReports(reading.homeId, reading.generation, due).finally(() => { reportsFetch = null; });
    }
  }
  return value;
}
// After a command, the bridge's power and setpoint are held back for a while, as in the main window.
function settled(action, args, value) {
  if (value?.cancelled) return;
  const until = Date.now() + SETTLE_MS;
  if (action === 'command') settle.set(`${args[0]}:${args[2]}`, until);
  else if (reading?.homeId === args[0]) for (const room of reading.rooms) settle.set(`${args[0]}:${room.id}`, until);
}
async function dashboardSummary() {
  const live = reading?.generation === 'CLASSIC' ? liveRooms(reading.homeId) : null;
  const drawn = reading ? await dashboardCurves() : {};
  return summary({ reading, live, mode: failover.mode, outage: failover.outage, status: trayState().text,
    quota: quota.status(), settle, language, ...drawn });
}
// A notice without data, like the main window's: the dashboard asks for its summary again.
function dashboardChanged() {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) dashboardWindow.webContents.send('tadomngr-dashboard-update');
}
function showDashboard() {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    if (dashboardWindow.isMinimized()) dashboardWindow.restore();
    dashboardWindow.show(); dashboardWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 440, height: 720, minWidth: 360, minHeight: 400, title: 'Tado° Manager · Dashboard', show: false,
    backgroundColor: windowBackground(), autoHideMenuBar: true, icon: windowIcon,
    webPreferences: { preload: path.join(directory, 'dashboard-preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false },
  });
  dashboardWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.once('ready-to-show', () => { win.show(); win.focus(); });
  win.on('closed', () => {
    if (dashboardWindow === win) dashboardWindow = null;
    // Opened alone (--dashboard) without a tray icon: nothing else is visible, so closing it quits.
    if (!tray && !quitting && !(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())) app.quit();
  });
  void win.loadURL(dashboardUi);
}
function trayState() {
  const driving = !!autopilot?.status().driving;
  if (failover.outage) return { colour: 'local', text: driving ? t('tray.outageOn') : t('tray.outageOff') };
  if (failover.mode === 'local') return { colour: 'local', text: driving ? t('tray.localOn') : t('tray.localOff') };
  if (failover.mode === 'cloud') return { colour: 'cloud', text: t('tray.cloud') };
  return { colour: 'idle', text: t('tray.idle') };
}
function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const { colour, text } = trayState();
  setTrayColour(colour);
  tray.setToolTip(`Tado° Manager · ${text}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: text, enabled: false },
    { type: 'separator' },
    { label: t('tray.open'), click: showWindow },
    { label: t('tray.dashboard'), click: showDashboard },
    { label: t('tray.about'), click: showAbout },
    { label: t('tray.quit'), click: () => { quitting = true; app.quit(); } },
  ]));
}
/* Every setImage makes Chromium write the picture to a new temporary folder and delete the previous one
   (Linux, StatusNotifierItem). A tray host still reading the previous one then finds no file and shows a
   placeholder for good (GNOME's AppIndicator extension: three dots). So the picture changes only when its
   colour does, once that colour has held for a moment. */
const trayImage = colour => nativeImage.createFromBitmap(trayBitmap(colour), { width: 32, height: 32 });
let trayColour = null, trayColourTimer = null;
function setTrayColour(colour) {
  clearTimeout(trayColourTimer);
  if (colour === trayColour) return;
  trayColourTimer = setTimeout(() => {
    if (!tray || tray.isDestroyed()) return;
    trayColour = colour;
    tray.setImage(trayImage(colour));
  }, 2000);
}
// Either a paired bridge or configured cloud ranges can keep control going in the background.
async function ensureTray() {
  if (!(cloudRanges?.configured && failover.mode === 'cloud')) {
    try { if (!(await pairing().store.load())) return false; } catch { return false; }
  }
  if (!tray) {
    trayColour = trayState().colour;
    tray = new Tray(trayImage(trayColour));
    tray.on('click', showWindow);
    setInterval(updateTray, 60000).unref?.();
  }
  updateTray();
  return true;
}
async function watch() {
  if (!(await ensureTray())) return;
  if (!monitor) {
    monitor = new Monitor({ probe });
    monitor.on('change', ({ online }) => { void onConnectivity(online); });
  }
  monitor.start();
}
async function onConnectivity(online) {
  if (switching || online !== monitor?.online) return;
  // Never switch under an operation in progress: try again shortly with the state of that moment.
  if (busy || loginActive) { setTimeout(() => { void onConnectivity(monitor?.online); }, 5000).unref?.(); return; }
  switching = true; busy = true;
  try { await failover.onConnectivity(online); } finally { switching = false; busy = false; }
}
async function cloudSession(session) {
  await failover.cloudSession();
  await cloudRanges.load();
  void watch();
  void startLive();
  return session;
}
async function pollCloudRanges() {
  if (busy || loginActive || !cloudRanges?.ready) return;
  busy = true;
  try { await cloudRanges.tick(); } finally {
    busy = false;
    if (failover.mode === 'cloud') notify('cloud-range');
  }
}
const active = () => (failover.mode === 'local' ? local : client);

function secureSession(s) {
  s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  s.setPermissionCheckHandler(() => false);
  s.on('will-download', event => event.preventDefault());
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100, height: 800, minWidth: 700, minHeight: 600, title: 'Tado° Manager', show: !startHidden || !!mainWindow,
    backgroundColor: windowBackground(), autoHideMenuBar: true, icon: windowIcon,
    webPreferences: { preload: path.join(directory, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  // With the tray, closing only hides the window: the watch and the autopilot keep running.
  mainWindow.on('close', event => {
    if (tray && !quitting) { event.preventDefault(); loginWindow?.close(); mainWindow.hide(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; loginWindow?.close(); auth.logout(); client.clear();
    forgetReading(); void leaveLocal(); });
  void mainWindow.loadURL(ui);
}

// Throwaway, sandboxed window on a fresh session partition: no cookies or storage outlive the login.
function openLoginWindow() {
  const isolated = session.fromPartition('login-' + randomUUID());
  secureSession(isolated);
  const win = new BrowserWindow({
    parent: mainWindow, width: 520, height: 760, title: t('login.title'),
    autoHideMenuBar: true,
    webPreferences: { session: isolated, nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true },
  });
  loginWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const cleanup = async () => {
    if (loginWindow === win) loginWindow = null;
    if (!win.isDestroyed()) win.close();
    await isolated.clearStorageData();
    await isolated.clearCache();
  };
  return { win, cleanup };
}

/* Device code flow (default): the user approves on tado°'s page, in this window or any other browser.
   The window only ever leaves for HTTPS pages; closing it does not cancel (the code can be used elsewhere). */
let deviceLogin = null;
async function deviceStart() {
  if (loginActive || busy) throw new ProtocolError('BUSY');
  loginActive = true;
  client.clear();
  quota.begin('connexion');
  try {
    const info = await auth.deviceBegin();
    const { win, cleanup } = openLoginWindow();
    const guard = (event, target) => {
      let parsed;
      try { parsed = new URL(target); } catch { event.preventDefault(); return; }
      if (parsed.protocol !== 'https:') event.preventDefault();
    };
    win.webContents.on('will-redirect', guard);
    win.webContents.on('will-navigate', guard);
    win.loadURL(info.verificationUriComplete).catch(() => {});
    deviceLogin = { cleanup };
    return { userCode: info.userCode, verificationUriComplete: info.verificationUriComplete, expiresIn: info.expiresIn };
  } catch (error) {
    loginActive = false;
    auth.logout();
    throw error;
  } finally { quota.end(); }
}
async function deviceWait() {
  const current = deviceLogin;
  if (!current) throw new ProtocolError('LOGIN_CANCELLED');
  quota.begin('connexion');
  try {
    await auth.deviceWait();
    return { connected: auth.connected, method: auth.method };
  } catch (error) {
    auth.logout();
    throw error;
  } finally {
    if (deviceLogin === current) deviceLogin = null;
    loginActive = false;
    quota.end();
    await current.cleanup();
  }
}

/* Web flow (opt-in, discouraged): reuses the tado° web app client and intercepts its redirect. */
async function login() {
  if (loginActive || busy) throw new ProtocolError('BUSY');
  loginActive = true;
  client.clear();
  const url = auth.begin();
  quota.begin('connexion');
  const { win, cleanup } = openLoginWindow();
  const timerMs = 300000;
  try {
    await new Promise((resolve, reject) => {
      let finishing = false;
      const timer = setTimeout(() => {
        if (!finishing) { finishing = true; reject(new ProtocolError('LOGIN_TIMEOUT')); win.close(); }
      }, timerMs);
      const navigate = (event, target) => {
        let parsed;
        try { parsed = new URL(target); } catch { event.preventDefault(); return; }
        const redirect = new URL(OAUTH.redirect);
        if (parsed.origin === redirect.origin && parsed.pathname === redirect.pathname) {
          event.preventDefault();
          if (finishing) return;
          finishing = true;
          clearTimeout(timer);
          auth.complete(target).then(resolve, reject).finally(() => { if (!win.isDestroyed()) win.close(); });
        } else if (parsed.protocol !== 'https:') event.preventDefault();
      };
      win.webContents.on('will-redirect', navigate);
      win.webContents.on('will-navigate', navigate);
      win.on('closed', () => {
        clearTimeout(timer);
        if (!finishing) { finishing = true; reject(new ProtocolError('LOGIN_CANCELLED')); }
      });
      win.loadURL(url).catch(() => {
        if (!finishing) { finishing = true; clearTimeout(timer);
          reject(new ProtocolError('LOGIN_LOAD_FAILED')); win.close(); }
      });
    });
    return { connected: auth.connected, method: auth.method };
  } catch (error) {
    auth.logout();
    throw error;
  } finally {
    loginActive = false;
    quota.end();
    await cleanup();
  }
}

/* Budget check before an operation that reaches the API. Throws when the quota cannot cover it.
   A read that would eat into the share reserved for heating commands needs an explicit yes. */
const KIND = { homes: 'connexion', snapshot: 'pieces', history: 'historique', command: 'commandes', homeAction: 'commandes', identify: 'commandes', schedule: 'autres', copy: 'autres' };
// The home (and room) a confirmation is about, by name: "Home: Our flat · room: Living room".
const where = ({ home, room }) => t('where.home', { home }) + (room ? t('where.room', { room }) : '');
// The home-wide actions; their confirmation texts are homeAction.<kind> and homeAction.<kind>.detail (src/i18n.mjs).
const HOME_ACTIONS = ['away', 'home', 'off', 'resume', 'boost'];
async function budget(action, args) {
  const cost = client.cost(action, args);
  const verdict = quota.check(cost, { command: ['command', 'homeAction', 'identify'].includes(action) });
  if (!verdict.reserve) return;
  const { remaining, reserve } = quota.status();
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: [t('button.cancel'), t('button.continue')], defaultId: 0, cancelId: 0,
    title: t('quota.title'),
    message: t('quota.message', { atLeast: cost.atLeast, requests: cost.requests, reserve }),
    detail: t('quota.detail', { remaining }),
  });
  if (result.response !== 1) throw new ProtocolError('QUOTA_RESERVE_DECLINED');
}

/* Local mode (HomeKit). Pairing and forgetting are confirmed natively: both change the bridge itself. */
async function localStatus() {
  const { store: s } = pairing();
  const available = s.available;
  let record = null, problem = null;
  try { record = await s.load(); } catch (error) { problem = error instanceof ProtocolError ? error.code : 'INTERNAL_ERROR'; }
  return { available, paired: !!record, problem, bridge: record ? record.bridge.name || record.bridge.id : null,
    homes: record ? record.homes.map(h => ({ id: h.id, name: h.name, rooms: h.zones.filter(z => z.type === 'HEATING').length,
      programmes: h.schedules ? Object.keys(h.schedules.zones).length : 0, copiedAt: h.schedules?.copiedAt ?? null })) : [],
    mappedAt: record?.mappedAt ?? null, connected: failover.mode === 'local' && !!local?.connected };
}
async function localPair(target, pin) {
  const { store: s } = pairing();
  if (!s.available) throw new ProtocolError('LOCAL_STORAGE_UNAVAILABLE');
  if (await s.load()) throw new ProtocolError('LOCAL_ALREADY_PAIRED');
  let bridge;
  if (typeof target === 'string') bridge = link.discovered(target);
  else if (target && typeof target === 'object' && localAddress(target.address)) {
    bridge = { id: null, address: target.address, port: hapPort(target.port), name: '' };
  } else throw new ProtocolError('INVALID_ADDRESS');
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: [t('button.cancel'), t('button.pair')], defaultId: 0, cancelId: 0,
    title: t('pair.title'), message: t('pair.message'), detail: t('pair.detail'),
  });
  if (result.response !== 1) return { cancelled: true };
  const paired = await link.pair(bridge, pin);
  paired.bridge.name = bridge.name;
  // Seed the room map with what the cloud session already read, when there is one.
  const ids = failover.mode === 'cloud' && auth.connected ? await auth.homeIds().catch(() => []) : [];
  const homes = ids.map(id => client.zoneMap(id)).filter(Boolean);
  await s.save({ ...paired, homes, mappedAt: homes.length ? Date.now() : null });
  return { paired: true };
}
async function localForget() {
  const { store: s } = pairing();
  const record = await s.load().catch(() => null);
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: [t('button.cancel'), t('button.forget')], defaultId: 0, cancelId: 0,
    title: t('forget.title'), message: t('forget.message'), detail: t('forget.detail'),
  });
  if (result.response !== 1) return { cancelled: true };
  let removed = false;
  if (record) { try { await link.unpair(record); removed = true; } catch { /* reported below */ } }
  await leaveLocal();
  await s.remove();
  return { forgotten: true, removedOnBridge: removed };
}

async function dispatch(action, args) {
  if (action === 'status') return failover.mode === 'local' ? { connected: !!local?.connected, method: 'local' }
    : { connected: auth.connected, method: auth.method };
  if (action === 'localStatus') return localStatus();
  if (action === 'about') return about();
  // Interface theme: local only, allowed at any time.
  if (action === 'theme') return { theme: nativeTheme.themeSource };
  if (action === 'themeSet') return setTheme(args[0]);
  // Interface language: local only, allowed at any time.
  if (action === 'language') return { language };
  if (action === 'languageSet') return setLanguage(args[0]);
  // Values already received from the bridge: no request, allowed while another operation runs.
  if (action === 'live') return liveRooms(args[0]);
  // The thresholds recorded for a day (Tado° Manager's own record, no tado° request): the charts read them again.
  if (action === 'historyRanges') return (await rangeDays(args[0], [args[1]]))[0];
  // The same for the heating power.
  if (action === 'historyPower') return powerDay(args[0], args[1]);
  // Whether the history files can be written, and that day's read: error codes only, no request.
  if (action === 'historyProblem') {
    pairing();
    const stores = [localHistory, rangeHistory, powerHistory, weatherStores().weatherHistory].map(h => h.health.status(args[0]));
    return { write: stores.find(s => s.write)?.write ?? null, read: stores.find(s => s.read)?.read ?? null };
  }
  // Outdoor weather: Open-Meteo or the disk, never tado°; allowed while another operation runs.
  if (action === 'weather') return weatherDay(args[0], args[1]);
  if (action === 'autopilot') {
    pairing();
    if (!autopilot.status().running) await autopilot.load();
    const cloud = failover.mode === 'cloud' ? cloudRanges.status() : null;
    return { ...autopilot.status(), cloud, active: failover.mode === 'local',
      journal: await (cloud ? cloudJournal : journal).list({ limit: 30 }) };
  }
  if (action === 'roomProgramGet' || action === 'roomProgramSet') return editRoomProgram(action, ...args);
  if (action === 'roomProgramExport') return exportProgram(...args);
  if (action === 'roomProgramImport') return importProgram();
  if (action === 'autopilotSet') return autopilotSet(args[0]);
  if (action === 'autopilotRange') return autopilotRange(...args);
  if (action === 'connectivity') {
    pairing();
    return { online: monitor?.online ?? null, since: monitor?.since ?? null, outage: failover.outage, mode: failover.mode };
  }
  if (action === 'reconcile') return failover.reconcile();
  if (action === 'reconcileDone') { await failover.reconcileDone(); return { done: true }; }
  if (action === 'startup') return startup();
  if (action === 'background') return { autostart: await autostart.enabled(), tray: !!tray, linux: process.platform === 'linux' };
  if (action === 'backgroundSet') {
    if (typeof args[0] !== 'boolean') throw new ProtocolError('INVALID_PARAMETER');
    if (process.platform === 'linux') await autostart.set(args[0]);
    else app.setLoginItemSettings({ openAtLogin: args[0], args: [HIDDEN_FLAG] });
    return { autostart: process.platform === 'linux' ? await autostart.enabled() : app.getLoginItemSettings().openAtLogin, tray: !!tray };
  }
  // Local-only actions: no network, allowed at any time.
  if (action === 'quota') return quota.status();
  if (action === 'traffic') return traffic.list();
  if (action === 'trafficDetail') return traffic.detail(args[0]);
  if (action === 'setReserve') { quota.setReserve(args[0]); return quota.status(); }
  if (action === 'estimate') {
    if (!Object.hasOwn(KIND, args[0]) || !Array.isArray(args[1])) throw new ProtocolError('INVALID_ACTION');
    return active().cost(args[0], args[1]);
  }
  if (action === 'logout') {
    // Also cancels a pending device login: the poll stops at its next tick, without another request.
    cloudRanges?.stop();
    auth.logout(); client.clear(); quota.forgetServer(); loginWindow?.close();
    // Signing out also forgets the session kept on this computer.
    await forgetSession();
    live?.stop();
    forgetReading();
    await failover.signOut();
    traffic.clear();
    return { connected: false };
  }
  if (action === 'login') {
    if (args[0] !== 'web') throw new ProtocolError('INVALID_ACTION');
    await chooseRemember(args[1]);
    return cloudSession(await login());
  }
  if (action === 'deviceStart') return deviceStart();
  if (action === 'deviceWait') {
    await chooseRemember(args[0]);
    return cloudSession(await deviceWait());
  }
  if (busy || loginActive) throw new ProtocolError('BUSY');
  busy = true;
  if (['localDiscover', 'localPair', 'localStart', 'localForget'].includes(action)) {
    try {
      if (action === 'localDiscover') {
        if (failover.mode === 'local') throw new ProtocolError('BUSY');
        return await link.discover();
      }
      if (action === 'localPair') {
        const result = await localPair(args[0], args[1]);
        if (result.paired) { void watch(); void startLive(); }
        return result;
      }
      if (action === 'localForget') {
        live?.stop();
        const result = await localForget();
        if (result.cancelled) void startLive();
        if (result.forgotten) {
          monitor?.stop();
          // Cloud ranges still need the background; otherwise nothing is left to do there: no tray, no autostart.
          if (!(await ensureTray())) { tray?.destroy(); tray = null; trayColour = null; await autostart.set(false).catch(() => {}); }
        }
        return result;
      }
      // Leaving the cloud session: the two modes never drive side by side. The live feed follows the new session.
      live?.stop();
      auth.logout(); client.clear(); quota.forgetServer();
      await failover.startLocal();
      cloudRanges?.stop();
      void watch();
      return { connected: true, method: 'local' };
    } finally { busy = false; }
  }
  if (failover.mode === 'local') {
    try { return await localDispatch(action, args); } finally { busy = false; }
  }
  quota.begin(KIND[action]);
  try {
    if (Object.hasOwn(KIND, action) && !['command', 'homeAction', 'identify'].includes(action)) await budget(action, args);
    if (action === 'homes') { const homes = await client.homes(); await keepPlaces(homes); return homes; }
    if (action === 'copy') {
      // Copy of the programmes for the local mode; the room map is refreshed first so the copy has a home.
      const [homeId] = args;
      const { store: s } = pairing();
      if (!(await s.load())) throw new ProtocolError('LOCAL_NOT_PAIRED');
      const map = client.zoneMap(homeId);
      if (!map) throw new ProtocolError('SNAPSHOT_REQUIRED');
      await s.updateHome(map);
      const copy = await client.scheduleCopy(homeId);
      await s.updateSchedules(homeId, copy);
      return { copiedAt: copy.copiedAt, rooms: Object.keys(copy.zones).length, failed: copy.failed.map(f => f.name) };
    }
    if (action === 'snapshot') {
      const rooms = await client.snapshot(args[0], args[1]);
      // Keeps the stored room map of a paired bridge current; never blocks the reading itself.
      if (args[1] === 'CLASSIC') {
        const map = client.zoneMap(args[0]);
        if (map) {
          await pairing().store.updateHome(map).catch(() => {});
          // The live feed maps rooms with this record: a new room or thermostat shows up at once.
          await local.reload().catch(() => {});
        }
      }
      return rooms;
    }
    if (action === 'history') return await client.history(args[0], args[1], args[2]);
    if (action === 'schedule') return await client.roomSchedule(args[0], args[1], args[2]);
    if (action === 'command') {
      const [home, generation, room, command] = args;
      if (!Number.isSafeInteger(home) || !Number.isSafeInteger(room)
        || !['CLASSIC', 'LINE_X'].includes(generation)
        || !command || !['set', 'resume'].includes(command.action)
        || (command.action === 'set' && (!['ON', 'OFF'].includes(command.power)
          || (command.power === 'ON' && !Number.isFinite(command.temperature))))) {
        throw new ProtocolError('INVALID_COMMAND');
      }
      const key = `${home}:${room}`, program = programOf(home, generation, room);
      const held = liveRange(cloudRanges?.pilot.settings.ranges[key], Date.now());
      // Back to the tado° programme for good: the schedule of the room is deleted, with its slots.
      const cloud = command.action === 'resume' && command.cloud === true;
      // Otherwise, on a room with a schedule of its own: back to it, unless it already runs.
      const back = command.action === 'resume' && !cloud && !!program && (held || cloudRanges.status().programStates[key] !== 'running');
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'question', buttons: [t('button.cancel'), t('button.confirm')], defaultId: 0, cancelId: 0,
        title: t('command.title'),
        message: command.action === 'resume' ? t(back ? 'command.resumeProgram' : cloud ? 'command.cloud' : 'command.resume')
          : command.power === 'OFF' ? t('command.off') : t('command.set', { celsius: command.temperature }),
        detail: where(client.names(home, generation, room)) + t('command.detail') + (cloud && program ? '\n\n' + t('command.cloudDetail') : '')
          + (held ? '\n\n' + t('range.stops') : ''),
      });
      if (result.response !== 1) return { cancelled: true };
      if (back) {
        if (held) await cloudRanges.pilot.updateRange(home, { id: room }, null);
        if (await cloudRanges.resumeProgram(home, room) === 'running') {
          return { applied: true, program: true, setting: cloudRanges.pilot.sent(home, room) };
        }
        // No slot in force, or it could not start yet: tado° takes over meanwhile.
        quota.begin(KIND[action]);
      }
      const order = command.action === 'resume' ? { action: 'resume' } : { ...command };
      if (command.action === 'set' && command.mode === 'NEXT_TIME_BLOCK' && program) {
        // The next slot of the room's own schedule, which tado° does not know. A timer lasts 24 h at most.
        Object.assign(order, { mode: 'TIMER', seconds: Math.min(86400, Math.max(60, Math.floor((nextSlotChange(program, Date.now()) - Date.now()) / 1000) - 5)) });
      }
      await budget('command', [home, generation, room, order]);
      // The client revalidates the session, room, capabilities, duration and payload.
      cloudRanges?.noteManual(home, room, { set: command.action === 'set' || back });
      await client.command(home, generation, room, order);
      // A command from the card replaces the range. A failed one only holds it: it may still have reached tado°.
      if (held && !back) await cloudRanges.pilot.updateRange(home, { id: room }, null);
      if (cloud && program) await cloudRanges.pilot.updateProgram(home, { id: room }, null);
      return { applied: true };
    }
    if (action === 'identify') {
      // Blinking a device changes nothing in the installation: no confirmation, but the quota is checked.
      const [home, generation, serial] = args;
      if (!Number.isSafeInteger(home) || !['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_DEVICE');
      await budget('identify', args);
      return await client.identify(home, generation, serial);
    }
    if (action === 'homeAction') {
      const [home, generation, kind] = args;
      if (!Number.isSafeInteger(home) || !['CLASSIC', 'LINE_X'].includes(generation) || !HOME_ACTIONS.includes(kind)) {
        throw new ProtocolError('INVALID_COMMAND');
      }
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'question', buttons: [t('button.cancel'), t('button.confirm')], defaultId: 0, cancelId: 0,
        title: t('homeAction.title'), message: t(`homeAction.${kind}`),
        detail: t(`homeAction.${kind}.detail`) + ' ' + where(client.names(home, generation)) + t('command.detail'),
      });
      if (result.response !== 1) return { cancelled: true };
      await budget('homeAction', args);
      // The client revalidates the home and the rooms concerned.
      const applied = await client.homeAction(home, generation, kind);
      if (kind === 'away' || kind === 'home') cloudRanges?.presenceChanged();
      else if (kind === 'resume') {
        // Each room on its own programme: its Tado° Manager slot in force, if any, otherwise the tado° schedule.
        const running = await cloudRanges?.resumeHome(home, applied.rooms.map(r => r.id)) ?? new Map();
        return { applied: true, rooms: applied.rooms.map(r => (running.has(r.id) ? { ...r, setting: running.get(r.id) } : r)) };
      } else {
        for (const key of Object.keys({ ...cloudRanges?.pilot.settings.ranges, ...cloudRanges?.pilot.settings.programs })) {
          const [configuredHome, room] = key.split(':').map(Number);
          if (configuredHome === home) cloudRanges.noteManual(home, room, { set: true });
        }
      }
      return { applied: true, ...applied };
    }
    throw new ProtocolError('INVALID_ACTION');
  } finally { busy = false; quota.end(); }
}

// The Tado° Manager schedule of a cloud room, if any.
function programOf(home, generation, room) {
  const program = cloudRanges?.pilot.settings.programs?.[`${home}:${room}`];
  return program?.generation === generation ? program : null;
}
/* When a temperature kept on the card ends (timestamp), from the duration chosen there; null: no limit.
   next: when the programme or schedule the room goes back to next changes. */
function rangeEnd(duration, next) {
  const now = Date.now();
  if (duration === null || duration.mode === 'MANUAL') return null;
  if (duration.mode === 'TIMER') return now + duration.seconds * 1000;
  if (!(next > now)) throw new ProtocolError('NEXT_BLOCK_UNKNOWN');
  return Math.max(next, now + 60000);
}
const validDuration = d => d === null || ['MANUAL', 'NEXT_TIME_BLOCK'].includes(d?.mode)
  || (d?.mode === 'TIMER' && Number.isInteger(d.seconds) && d.seconds >= 60 && d.seconds <= 7 * 86400);
// A time for the confirmations, with its day when it is not within a day.
const endText = at => new Date(at).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB',
  { hour: '2-digit', minute: '2-digit', ...(at - Date.now() > 86400000 ? { weekday: 'long' } : {}) });

function validCommand([home, generation, room, command]) {
  if (!Number.isSafeInteger(home) || !Number.isSafeInteger(room)
    || !['CLASSIC', 'LINE_X'].includes(generation)
    || !command || !['set', 'resume'].includes(command.action)
    || (command.action === 'set' && (!['ON', 'OFF'].includes(command.power)
      || (command.power === 'ON' && !Number.isFinite(command.temperature))))) {
    throw new ProtocolError('INVALID_COMMAND');
  }
}

/* Autopilot settings. Switching it on is confirmed natively: from then on Tado° Manager changes setpoints by itself. */
async function autopilotSet(patch) {
  pairing();
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)
    || Object.keys(patch).some(k => !['enabled', 'failover', 'away', 'awayCelsius', 'openWindow', 'safetySetpoint'].includes(k))) {
    throw new ProtocolError('INVALID_PARAMETER');
  }
  // "enabled" drives the bridge right now: only meaningful in local mode.
  if ('enabled' in patch && failover.mode !== 'local') throw new ProtocolError('LOCAL_NOT_CONNECTED');
  if (patch.failover === true && !(await autopilot.load()).failover) {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: [t('button.cancel'), t('button.enable')], defaultId: 0, cancelId: 0,
      title: t('failover.title'), message: t('failover.message'), detail: t('failover.detail'),
    });
    if (result.response !== 1) return { cancelled: true, ...autopilot.status() };
  }
  if (patch.enabled === true && !autopilot.settings.enabled) {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: [t('button.cancel'), t('button.enable')], defaultId: 0, cancelId: 0,
      title: t('autopilot.title'), message: t('autopilot.message'), detail: t('autopilot.detail'),
    });
    if (result.response !== 1) return { cancelled: true, ...autopilot.status() };
  }
  const settings = await autopilot.update(patch);
  // Ranges are also driven by the cloud pilot, whose settings live in their own file.
  if ('safetySetpoint' in patch) await cloudRanges.pilot.update({ safetySetpoint: settings.safetySetpoint });
  // The change takes effect right away rather than at the next minute.
  if (failover.mode === 'local') await autopilot.tick({ refresh: true });
  return { ...autopilot.status(), settings };
}

// Keeps a room around the temperature chosen on its card, within the delta chosen with it (default: the room's last one).
// duration: { mode, seconds } as for a command; null: no limit. A null temperature stops it.
async function autopilotRange(home, roomId, celsius, generation, delta = null, duration = null) {
  if (!Number.isSafeInteger(home) || !Number.isSafeInteger(roomId) || (celsius !== null && !Number.isFinite(celsius))
      || (delta !== null && !validDelta(delta)) || !validDuration(duration)) {
    throw new ProtocolError('INVALID_PARAMETER');
  }
  const around = pilot => (celsius === null ? null : rangeAround(celsius, delta ?? pilot.delta(home, roomId)));
  if (failover.mode === 'cloud' && auth.connected) return setCloudRange(home, generation, roomId, around(cloudRanges.pilot), delta, duration);
  if (failover.mode !== 'local') throw new ProtocolError('LOCAL_NOT_CONNECTED');
  const range = around(autopilot);
  const key = `${home}:${roomId}`;
  const existing = autopilot.settings.ranges[key];
  if (range === null) {
    if (!existing) return { applied: false };
    await autopilot.updateRange(home, { id: roomId }, null);
  } else {
    const rooms = await local.snapshot(home, 'CLASSIC');
    const room = rooms.find(item => item.id === roomId);
    validateRoomRange(range, room);
    const until = rangeEnd(duration, room.nextBlockAt);
    if (!liveRange(existing, Date.now()) || (existing.serial && existing.serial !== room.devices?.[0]?.serial)) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', buttons: [t('button.cancel'), t('button.enable')], defaultId: 0, cancelId: 0,
        title: t('range.title'), message: t('range.confirm', { room: room.name, min: range.min, max: range.max }),
        ...(until ? { detail: t(room.resume ? 'range.until' : 'local.noResume', { time: endText(until) }) } : {}),
      });
      if (response !== 1) return { cancelled: true };
    }
    if (failover.mode !== 'local' || !local.connected) throw new ProtocolError('LOCAL_NOT_CONNECTED');
    await autopilot.updateRange(home, room, { ...range, until });
    await saveDelta(home, roomId, delta);
  }
  if (failover.mode === 'local') await autopilot.tick({ refresh: true });
  return { applied: true };
}

// The delta of a room, the same in cloud and local mode. Saved once the range is accepted: it already has this width.
async function saveDelta(home, roomId, delta) {
  if (delta === null) return;
  await autopilot.updateDelta(home, roomId, delta);
  await cloudRanges.pilot.updateDelta(home, roomId, delta);
}

// Weekly slots are a cloud overlay, separate from the native schedule and the HomeKit copy.
async function editRoomProgram(action, home, generation, id, slots) {
  if (!Number.isSafeInteger(home) || home <= 0 || !Number.isSafeInteger(id) || id <= 0
      || !['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_PARAMETER');
  if (failover.mode !== 'cloud' || !auth.connected) throw new ProtocolError('NOT_CONNECTED');
  if (loginActive) throw new ProtocolError('BUSY');
  // The check made every minute takes a few seconds: wait for it instead of refusing the edit.
  for (const end = Date.now() + 15000; busy && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 100));
  if (busy || loginActive) throw new ProtocolError('BUSY');
  busy = true;
  try {
    pairing();
    if (!(await auth.homeIds()).includes(home)) throw new ProtocolError('HOME_NOT_ALLOWED');
    const pilot = cloudRanges.pilot, key = `${home}:${id}`;
    const room = client.cachedRoom(home, generation, id);
    if (!room?.controllable || room.type !== 'HEATING') throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    const saved = pilot.settings.programs?.[key];
    // This computer's time zone only stands in until the home's is known.
    const timeZone = client.homeTimeZone(home) || saved?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (action === 'roomProgramGet') return { timeZone, slots: saved?.generation === generation ? saved.slots : [] };

    if (!Array.isArray(slots)) throw new ProtocolError('INVALID_ROOM_PROGRAM');
    if (!slots.length && !saved) return { applied: false, empty: true };
    const program = slots.length ? { timeZone, slots } : null;
    // Refused before the confirmation, not after it.
    if (program) checkRoomProgram(room, program);
    // A temperature set by hand goes before the schedule until it ends: keep it, or apply the schedule now.
    const held = liveRange(pilot.settings.ranges[key], Date.now()) ? pilot.settings.ranges[key] : null;
    const byHand = !!program && !held && room.manual === true && !(Number.isFinite(room.until) && room.until <= Date.now()) && !cloudRanges.owns(room, key);
    const current = program && (held ?? (byHand ? room : null));
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', defaultId: !current || current.until ? 1 : 2, cancelId: 0,
      buttons: current ? [t('button.cancel'), t('roomProgram.keep'), t('roomProgram.now')] : [t('button.cancel'), t('button.confirm')],
      title: t('roomProgram.title'), message: program ? t('roomProgram.confirm', { room: room.name }) : t('roomProgram.confirmRemove', { room: room.name }),
      detail: program ? t('roomProgram.detail', { timeZone }) + (current ? '\n\n' + t(current.until ? 'roomProgram.current' : 'roomProgram.currentNoEnd', { time: current.until ? endText(current.until) : '' }) : '') : t('roomProgram.removeDetail'),
    });
    if (response !== 1 && !(current && response === 2)) return { cancelled: true };
    if (failover.mode !== 'cloud' || !auth.connected) throw new ProtocolError('NOT_CONNECTED');
    await pilot.updateProgram(home, room, program, generation);
    // Saved from here on: what follows only applies it, and its failure is told apart.
    let error = null;
    try {
      if (response === 2) {
        if (held) await pilot.updateRange(home, { id }, null);
        await cloudRanges.resumeRoom(home, id, generation);
      }
      await cloudRanges.releaseSlot(home, id, generation);
    } catch (e) { error = e?.code ?? 'INTERNAL_ERROR'; }
    await cloudRanges.tick({ force: true });
    if (program) void watch();
    const status = cloudRanges.status();
    return { applied: true, program: pilot.settings.programs[key] ?? null, setting: pilot.sent(home, id),
      state: status.programStates[key] ?? null, error: error ?? status.error };
  } finally { busy = false; }
}

/* The slots of the editor, to and from a file the user chooses. Nothing is applied: an import only fills the editor, and
   saving it goes through the same checks and confirmation as slots typed by hand. */
const programFilters = () => [{ name: t('roomProgram.fileType'), extensions: ['json'] }, { name: t('roomProgram.allFiles'), extensions: ['*'] }];
async function exportProgram(program, room) {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, { title: t('roomProgram.exportTitle'), filters: programFilters(),
    defaultPath: path.join(app.getPath('documents'), programFileName(t('roomProgram.fileName'), room)) });
  if (canceled || !filePath) return { cancelled: true };
  await writeProgram(filePath, program);
  return { file: path.basename(filePath) };
}
async function importProgram() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { title: t('roomProgram.importTitle'), filters: programFilters(),
    defaultPath: app.getPath('documents'), properties: ['openFile'] });
  if (canceled || !filePaths?.length) return { cancelled: true };
  return { slots: await readProgram(filePaths[0]), file: path.basename(filePaths[0]) };
}

async function setCloudRange(home, generation, roomId, range, delta, duration) {
  if (home <= 0 || !['CLASSIC', 'LINE_X'].includes(generation)) throw new ProtocolError('INVALID_PARAMETER');
  if (busy || loginActive) throw new ProtocolError('BUSY');
  busy = true;
  try {
    if (!(await auth.homeIds()).includes(home)) throw new ProtocolError('HOME_NOT_ALLOWED');
    const pilot = cloudRanges.pilot;
    const existing = pilot.settings.ranges[`${home}:${roomId}`];
    if (range === null) {
      if (existing?.generation !== generation) return { applied: false };
      await pilot.updateRange(home, { id: roomId }, null);
      return { applied: true };
    }
    let room = client.cachedRoom(home, generation, roomId);
    if (!room) room = (await cloudRanges.read(home, generation)).find(item => item.id === roomId);
    if (room?.type !== 'HEATING') throw new ProtocolError('ROOM_NOT_CONTROLLABLE');
    validateRoomRange(range, room);
    const program = programOf(home, generation, roomId);
    let next = program ? nextSlotChange(program, Date.now()) : room.nextBlockAt;
    if (duration?.mode === 'NEXT_TIME_BLOCK' && !(next > Date.now())) {
      // The last reading is too old to tell: read again.
      next = (await cloudRanges.read(home, generation)).find(item => item.id === roomId)?.nextBlockAt;
    }
    const until = rangeEnd(duration, next);
    if (existing?.generation !== generation || !liveRange(existing, Date.now())) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', buttons: [t('button.cancel'), t('button.enable')], defaultId: 0, cancelId: 0,
        title: t('range.title'), message: t('range.confirm', { room: room.name, min: range.min, max: range.max }),
        detail: [until ? t('range.until', { time: endText(until) }) : '', program ? t(until ? 'range.program' : 'range.programNoEnd') : '', t('range.cloudDetail')]
          .filter(Boolean).join('\n\n'),
      });
      if (response !== 1) return { cancelled: true };
    }
    if (failover.mode !== 'cloud' || !auth.connected) throw new ProtocolError('NOT_CONNECTED');
    await pilot.updateRange(home, room, { ...range, until }, generation);
    await saveDelta(home, roomId, delta);
    await cloudRanges.tick({ force: true });
    await ensureTray();
    // What was sent, for the card: no new reading (quota).
    return { applied: true, setting: pilot.sent(home, roomId), until };
  } finally { busy = false; }
}

/* At launch: with a paired bridge and failover on, an unreachable tado° host means Tado° Manager starts in local mode
   (there is no cloud session to keep: tokens never outlive the process). */
async function chooseRemember(value) {
  if (typeof value !== 'boolean') throw new ProtocolError('INVALID_PARAMETER');
  remember = value && sessionStore().available;
  if (!remember) await sessionStore().remove().catch(() => {});
}

async function startup() {
  if (failover.mode) return { connected: true, method: failover.mode === 'local' ? 'local' : auth.method, outage: !!failover.outage };
  // Session kept from a previous run: exchanged for a fresh token before anything else.
  const saved = await sessionStore().load().catch(() => null);
  let expired = false;
  if (saved) {
    remember = true;
    auth.restore(saved);
    quota.begin('connexion');
    try {
      await auth.access();
      await watch();
      return { ...(await cloudSession({ connected: true, method: auth.method })), restored: true };
    } catch {
      // Rejected by tado°: signed out (the file is already gone). Unreachable: kept in memory, see below.
      expired = !auth.connected;
    } finally { quota.end(); }
  }
  await watch();
  if (!monitor) return restoredOffline(expired);
  busy = true;
  try {
    const result = await failover.startup(probe);
    if (result.connected) return { connected: true, method: 'local', outage: true };
    return result.bridgeUnreachable ? { ...(await restoredOffline(expired)), bridgeUnreachable: true } : restoredOffline(expired);
  } finally { busy = false; }
}
// No takeover: with a kept session that tado° could not be asked about (no internet), Tado° Manager still opens in
// cloud mode, as after a login: requests fail until internet is back, and the watch takes over if it can.
async function restoredOffline(expired) {
  if (auth.connected) return { ...(await cloudSession({ connected: true, method: auth.method })), restored: true, offline: true };
  return { connected: false, expired };
}

// Same closed list as the cloud path, without quota; history comes from what Tado° Manager recorded locally.
async function localDispatch(action, args) {
  if (action === 'homes') return local.homes();
  if (action === 'snapshot') return local.snapshot(args[0], args[1]);
  // The programme viewer reads the copy made for the local mode.
  if (action === 'schedule') {
    if (!Number.isSafeInteger(args[2])) throw new ProtocolError('INVALID_ID');
    return local.roomSchedule(args[0], args[2]);
  }
  if (action === 'history') {
    const [home, generation, date] = args;
    reportDate(date);
    const rooms = await local.snapshot(home, generation);
    return localHistory.day(home, date, rooms);
  }
  if (action === 'command') {
    validCommand(args);
    const [home, , room, command] = args;
    const held = liveRange(autopilot.settings.ranges[`${home}:${room}`], Date.now());
    // The bridge would end the setpoint by the room's own tado° setting: the autopilot holds it for the duration chosen.
    const duration = command.action === 'set' && command.mode !== undefined ? { mode: command.mode, seconds: command.seconds } : null;
    if (!validDuration(duration)) throw new ProtocolError('INVALID_DURATION');
    const target = duration && (await local.snapshot(home, args[1])).find(item => item.id === room);
    const until = () => rangeEnd(duration, target?.nextBlockAt);
    const planned = until();
    // For "Programme", the confirmation names exactly what will be sent, from the copied programme.
    let resume = t('local.resume');
    if (command.action === 'resume') {
      const { block } = local.resumePlan(home, room);
      if (block) resume = block.power === 'OFF' ? t('local.resumeOff', { end: block.end })
        : t('local.resumeOn', { celsius: block.celsius, end: block.end });
    }
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question', buttons: [t('button.cancel'), t('button.confirm')], defaultId: 0, cancelId: 0,
      title: t('local.title'),
      message: command.action === 'resume' ? resume
        : command.power === 'OFF' ? t('command.off') : t('command.set', { celsius: command.temperature }),
      detail: where({ home: local.homeName(home), room: local.roomName(home, room) || t('room.name', { id: room }) })
        + t('local.detail') + (duration ? '\n\n' + t('local.held') : '')
        + (planned ? ' ' + t(target?.resume ? 'range.until' : 'local.noResume', { time: endText(planned) }) : '') + (held ? '\n\n' + t('range.stops') : ''),
    });
    if (result.response !== 1) return { cancelled: true };
    const plan = command.action === 'resume' ? local.resumePlan(home, room) : null;
    const setting = plan ? (plan.block?.power === 'OFF' ? { power: 'OFF' } : { power: 'ON', celsius: plan.block?.celsius ?? null })
      : command.power === 'OFF' ? { power: 'OFF' } : { power: 'ON', celsius: command.temperature };
    // Hold the automatic decision before the command enters the shared HomeKit queue.
    autopilot?.noteManual(home, room);
    let failure = null;
    try { await local.command(home, args[1], room, command); } catch (error) { failure = error; }
    // Journal even a failed write: it may still have reached the bridge.
    await journal.add({ home, room, name: local.roomName(home, room), reason: 'manuel', ...setting,
      ok: !failure, error: failure?.code ?? null }).catch(() => {});
    if (failure) throw failure;
    if (duration && target) await autopilot.updateFixed(home, target, { ...setting, until: until() });
    else if (held || autopilot.settings.fixed?.[`${home}:${room}`]) {
      await autopilot.updateRange(home, { id: room }, null);
      // Without the range, the copied programme must still leave the command alone until its next block.
      autopilot.noteManual(home, room);
    }
    return { applied: true };
  }
  throw new ProtocolError('INVALID_ACTION');
}

/* Former technical name "mytado" (src/migration.mjs): at the first launch under "tadomngr", the pairing, the kept
   session, the history, the journal and the settings are taken over, and so is the autostart entry. */
function decryptLegacy(files) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.execPath, app.isPackaged ? [LEGACY.flag] : [app.getAppPath(), LEGACY.flag],
      { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const answer = JSON.parse(out.slice(out.lastIndexOf('{"ok"')));
        if (answer.ok) resolve(answer.texts); else reject(new Error('LEGACY_DECRYPT_FAILED'));
      } catch { reject(new Error('LEGACY_DECRYPT_FAILED')); }
    });
    child.stdin.end(JSON.stringify(files));
  });
}
// The former version still running holds its data folder: it must be closed first.
function legacyRunning(dir) {
  try {
    const pid = Number(readlinkSync(path.join(dir, 'SingletonLock')).split('-').pop());
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}
async function migrate() {
  const appData = app.getPath('appData'), oldDir = path.join(appData, LEGACY.name);
  // Only from and to the default folders: a profile set elsewhere (smoke test) never touches the real data.
  if (app.getPath('userData') !== path.join(appData, app.getName())) return true;
  if (legacyRunning(oldDir)) {
    dialog.showErrorBox('Tado° Manager', t('migrate.running'));
    return false;
  }
  try {
    await migrateLegacy({ oldDir, newDir: app.getPath('userData'), decrypt: decryptLegacy,
      encrypt: text => { if (!cipher.available()) throw new Error('keyring'); return cipher.encrypt(text); } });
  } catch {
    dialog.showErrorBox('Tado° Manager', t('migrate.failed', { dir: oldDir }));
  }
  await autostart.adopt(path.join(path.dirname(autostart.file), LEGACY.desktop)).catch(() => {});
  return true;
}

// One instance only: starting Tado° Manager again shows the running one.
if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', (_event, argv) => {
  if (!app.isReady()) return;
  if (argv.includes(DASHBOARD_FLAG)) showDashboard(); else showWindow();
});
// The communications still waiting to be written go to disk first (2 s at most), then the quit goes on.
let logWritten = false;
app.on('before-quit', event => {
  quitting = true; cloudRanges?.stop();
  if (logWritten || !traffic.log) return;
  event.preventDefault();
  logWritten = true;
  Promise.race([traffic.log.flush(), new Promise(resolve => setTimeout(resolve, 2000))]).finally(() => app.quit());
});

app.whenReady().then(async () => {
await probeKeyring();
// From the new data folder (the former version had no such file): the migration's messages already follow it.
await loadLanguage();
// Before anything reads the data folder.
if (!(await migrate())) { app.exit(0); return; }
// The communications are also written to disk from here on (one file per day, 30 days kept); old files go now.
traffic.log = new CommLog({ directory: path.join(app.getPath('userData'), 'comm-log') });
void traffic.log.prune().catch(() => {});
secureSession(session.defaultSession);
nativeTheme.themeSource = await themeFile().load();
// The window background (seen while resizing or loading) follows the theme, whatever changed it.
nativeTheme.on('updated', () => {
  for (const win of [mainWindow, dashboardWindow]) if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground());
});
ipcMain.handle('tadomngr', async (event, action, ...args) => {
  if (!mainWindow || event.sender !== mainWindow.webContents
    || event.senderFrame !== mainWindow.webContents.mainFrame
    || event.senderFrame.url !== ui) throw new Error('Forbidden sender');
  try {
    let value = await dispatch(action, args);
    // What the dashboard shows: the rooms just read, and the commands just sent.
    if (action === 'snapshot') keepReading(args[0], args[1], value);
    if (action === 'history') {
      keepReport(args[0], args[1], args[2], value);
      value = await withRecords(args[0], args[2], value);
    }
    if (action === 'command' || action === 'homeAction') settled(action, args, value);
    // The quota figure may have moved with any call.
    dashboardChanged();
    return { ok: true, value, quota: quota.status() };
  } catch (error) {
    // A network failure on a real request is a hint for the internet watch.
    if (error instanceof ProtocolError) monitor?.report(error.code);
    // An unexpected exception becomes INTERNAL_ERROR for the page; its type and message (never a body, a token or a
    // stack) go to the terminal, so the cause can be found.
    if (!(error instanceof ProtocolError)) console.error(`[Tado° Manager] ${action}: ${error?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 300)}`);
    // Never return remote bodies, URLs, credentials or stack traces to the renderer.
    return { ok: false, quota: quota.status(), error: {
      code: error instanceof ProtocolError ? error.code : 'INTERNAL_ERROR',
      status: error instanceof ProtocolError ? error.status : 0,
      retryAfter: error instanceof ProtocolError ? error.retryAfter : null,
    } };
  }
});
// Only the dashboard window may use its channel, and only for its two read-only actions.
ipcMain.handle('tadomngr-dashboard', async (event, action) => {
  // A last request from a dashboard being closed (at shutdown): no window, nothing to answer.
  if (!dashboardWindow) return { ok: false, error: { code: 'CLOSED' } };
  if (event.sender !== dashboardWindow.webContents
    || event.senderFrame !== dashboardWindow.webContents.mainFrame
    || event.senderFrame.url !== dashboardUi) throw new Error('Forbidden sender');
  if (action === 'summary') return { ok: true, value: await dashboardSummary() };
  if (action === 'open') { showWindow(); return { ok: true, value: true }; }
  return { ok: false, error: { code: 'INVALID_ACTION' } };
});
createWindow();
setInterval(() => { void pollCloudRanges(); }, 60000).unref?.();
setInterval(() => { void recordWeather(); }, 30 * 60000).unref?.();
if (startDashboard) showDashboard();
// The watch and the tray do not wait for the page. Started hidden without a paired bridge: nothing to do
// in the background, so the window is shown (unless the dashboard was asked for: it is the window then).
void watch().then(() => { if (startHidden && !startDashboard && !tray) showWindow(); });
});
app.on('activate', () => { if (!mainWindow) createWindow(); });
// With the tray, the app stays without a window, unless it is quitting: the quit resumed after before-quit can end here.
app.on('window-all-closed', () => { if (quitting || (process.platform !== 'darwin' && !tray)) app.quit(); });
