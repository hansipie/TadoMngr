import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

// Runs the actual entrypoint and preload, but never opens the remote login page.
const watchdog = setTimeout(() => { console.error('SMOKE_TIMEOUT'); app.exit(1); }, 20000);
app.whenReady().then(async () => {
try {
  // Own profile: never touches the real pairing, and the single-instance lock does not clash with a running Tado° Manager.
  app.setPath('userData', (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'tadomngr-smoke-')));
  await import('../electron/main.mjs');
  // The window opens once the start-up work (keyring check, migration) is done: wait for it (the watchdog bounds this).
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await new Promise(resolve => setTimeout(resolve, 20));
  if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  const result = await win.webContents.executeJavaScript(`(async () => ({
    title: document.title,
    heading: document.querySelector('h1')?.textContent,
    loginVisible: !document.getElementById('login').hidden,
    bridge: Object.keys(window.tado).sort(),
    nodeAvailable: typeof require !== 'undefined' || typeof process !== 'undefined',
    status: await window.tado.status(),
    about: await window.tado.about(),
    aboutButton: document.getElementById('about-open').textContent,
    localStatus: await window.tado.localStatus(),
    methods: [...document.querySelectorAll('input[name="method"]')].map(input => input.value),
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
    unauthorizedCommand: await window.tado.command(42, 'CLASSIC', 7, {action:'invalid'}),
    // The page's scripts share one global scope: a name declared twice stops a whole script. One function of each.
    scripts: [typeof renderRooms, typeof updateHistoryCost, typeof renderQuota]
  }))()`);
  assert.equal(result.title, 'Tado° Manager');
  assert.equal(result.heading, 'Tado° Manager');
  assert.equal(result.loginVisible, true);
  assert.equal(result.nodeAvailable, false);
  assert.deepEqual(result.bridge, ['about', 'autopilot', 'autopilotSet', 'background', 'backgroundSet', 'command', 'connectivity', 'copySchedules', 'deviceStart', 'deviceWait', 'estimate', 'featureRead', 'featureWrite',
    'history', 'homeAction', 'homes', 'identify', 'live', 'localDiscover', 'localForget', 'localPair', 'localStart', 'localStatus', 'login', 'logout', 'onEvent', 'quota',
    'reconcile', 'reconcileDone', 'schedule', 'setReserve', 'snapshot', 'startup', 'status']);
  assert.equal(result.aboutButton, 'À propos');
  assert.equal(result.about.value.name, 'Tado° Manager');
  assert.equal(result.about.value.credit, 'ansicode');
  assert.equal(result.about.value.version, JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert.equal(result.status.ok, true);
  assert.equal(result.status.value.connected, false);
  // Local (HomeKit) mode is listed second and answers without any network (read-only status).
  assert.deepEqual(result.methods, ['device', 'local', 'web']);
  assert.equal(result.localStatus.ok, true);
  assert.equal(typeof result.localStatus.value.paired, 'boolean');
  assert.equal(result.unauthorizedCommand.ok, false);
  assert.equal(result.unauthorizedCommand.error.code, 'INVALID_COMMAND');
  assert.ok(result.csp.includes("connect-src 'none'"));
  assert.deepEqual(result.scripts, ['function', 'function', 'function'], 'a page script did not load');
  const prefs = win.webContents.getLastWebPreferences();
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  const external = await win.webContents.executeJavaScript("window.open('https://unused.invalid') === null");
  assert.equal(external, true);
  console.log('SMOKE_OK: real Electron window, sandbox, preload, IPC, CSP and popup blocking.');
  app.exit(0);
} catch (error) {
  console.error(error);
  app.exit(1);
} finally { clearTimeout(watchdog); }
});
