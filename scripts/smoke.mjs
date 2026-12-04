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
    aboutButton: document.getElementById('about-open').getAttribute('aria-label'),
    localStatus: await window.tado.localStatus(),
    methods: [...document.querySelectorAll('input[name="method"]')].map(input => input.value),
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
    unauthorizedCommand: await window.tado.command(42, 'CLASSIC', 7, {action:'invalid'}),
    // Theme: "system" by default; forcing dark switches the page's prefers-color-scheme; an unknown value is refused.
    themeDefault: (await window.tado.theme()).value.theme,
    themePicker: document.getElementById('theme').dataset.theme,
    themeDark: (await window.tado.themeSet('dark')).value.theme,
    darkPage: await new Promise(resolve => setTimeout(() => resolve(matchMedia('(prefers-color-scheme: dark)').matches
      && getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), 200)),
    themeLight: (await window.tado.themeSet('light')).value.theme,
    lightPage: await new Promise(resolve => setTimeout(() => resolve(!matchMedia('(prefers-color-scheme: dark)').matches), 200)),
    themeInvalid: await window.tado.themeSet('neon'),
    themeKept: (await window.tado.theme()).value.theme,
    // Language: none stored, so the system locale's; switching rewrites the page; an unknown value is refused.
    languageDefault: (await window.tado.language()).value.language,
    languageInvalid: await window.tado.languageSet('de'),
    languageFrench: await (async () => { document.getElementById('language').click(); await new Promise(r => setTimeout(r, 300));
      if (document.documentElement.lang !== 'fr') { document.getElementById('language').click(); await new Promise(r => setTimeout(r, 300)); }
      return [document.documentElement.lang, document.getElementById('about-open').getAttribute('aria-label'), document.getElementById('login').textContent,
        document.getElementById('language').textContent, (await window.tado.language()).value.language]; })(),
    languageEnglish: await (async () => { document.getElementById('language').click(); await new Promise(r => setTimeout(r, 300));
      return [document.documentElement.lang, document.getElementById('about-open').getAttribute('aria-label'), document.getElementById('login').textContent,
        document.getElementById('language').textContent, (await window.tado.language()).value.language]; })(),
    // The page's scripts share one global scope: a name declared twice stops a whole script. One function of each.
    scripts: [typeof renderRooms, typeof updateHistoryCost, typeof renderQuota]
  }))()`);
  assert.equal(result.title, 'Tado° Manager');
  assert.equal(result.heading, 'Tado° Manager');
  assert.equal(result.loginVisible, true);
  assert.equal(result.nodeAvailable, false);
  assert.deepEqual(result.bridge, ['about', 'autopilot', 'autopilotSet', 'background', 'backgroundSet', 'command', 'connectivity', 'copySchedules', 'deviceStart', 'deviceWait', 'estimate', 'featureRead', 'featureWrite',
    'history', 'homeAction', 'homes', 'identify', 'language', 'languageSet', 'live', 'localDiscover', 'localForget', 'localPair', 'localStart', 'localStatus', 'login', 'logout', 'onEvent', 'quota',
    'reconcile', 'reconcileDone', 'schedule', 'setReserve', 'snapshot', 'startup', 'status', 'theme', 'themeSet']);
  assert.equal(result.aboutButton, result.languageDefault === 'fr' ? 'À propos' : 'About');
  assert.ok(['en', 'fr'].includes(result.languageDefault));
  assert.equal(result.languageInvalid.ok, false);
  assert.equal(result.languageInvalid.error.code, 'INVALID_PARAMETER');
  assert.deepEqual(result.languageFrench, ['fr', 'À propos', 'Se connecter avec tado°', 'FR', 'fr']);
  assert.deepEqual(result.languageEnglish, ['en', 'About', 'Sign in with tado°', 'EN', 'en']);
  assert.equal(JSON.parse((await import('node:fs')).readFileSync((await import('node:path')).join(app.getPath('userData'), 'ui-language.json'), 'utf8')).language, 'en');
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
  assert.equal(result.themeDefault, 'system');
  assert.equal(result.themePicker, 'system');
  assert.equal(result.themeDark, 'dark');
  assert.equal(result.darkPage, '#141b1c');
  assert.equal(result.themeLight, 'light');
  assert.equal(result.lightPage, true);
  assert.equal(result.themeInvalid.ok, false);
  assert.equal(result.themeInvalid.error.code, 'INVALID_PARAMETER');
  assert.equal(result.themeKept, 'light');
  assert.equal(JSON.parse((await import('node:fs')).readFileSync((await import('node:path')).join(app.getPath('userData'), 'ui-settings.json'), 'utf8')).theme, 'light');
  assert.deepEqual(result.scripts, ['function', 'function', 'function'], 'a page script did not load');
  const prefs = win.webContents.getLastWebPreferences();
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  const external = await win.webContents.executeJavaScript("window.open('https://unused.invalid') === null");
  assert.equal(external, true);
  // Dashboard (tray menu, or a second launch with --dashboard): its own window and its own read-only bridge.
  assert.equal(await win.webContents.executeJavaScript('typeof window.dashboard'), 'undefined');
  app.emit('second-instance', {}, [process.execPath, '--dashboard'], process.cwd());
  let board;
  while (!(board = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/dashboard.html')))) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  if (board.webContents.isLoading()) await new Promise(resolve => board.webContents.once('did-finish-load', resolve));
  const dash = await board.webContents.executeJavaScript(`(async () => {
    const summary = await window.dashboard.summary();
    await new Promise(resolve => setTimeout(resolve, 200));
    return { bridge: Object.keys(window.dashboard).sort(), tado: typeof window.tado, nodeAvailable: typeof require !== 'undefined',
      summary, status: document.getElementById('dash-status').textContent, empty: !document.getElementById('dash-empty').hidden,
      lang: document.documentElement.lang, open: document.getElementById('dash-open').textContent,
      rooms: document.querySelectorAll('.dash-room').length, popup: window.open('https://unused.invalid') === null };
  })()`);
  assert.deepEqual(dash.bridge, ['onUpdate', 'openApp', 'summary']);
  assert.equal(dash.tado, 'undefined');
  assert.equal(dash.nodeAvailable, false);
  assert.equal(dash.summary.ok, true);
  assert.equal(dash.summary.value.ready, false);
  // The main window switched to English last: the dashboard follows it.
  assert.equal(dash.summary.value.language, 'en');
  assert.equal(dash.status, 'Not signed in · watching the connection');
  assert.equal(dash.lang, 'en');
  assert.equal(dash.open, 'Open Tado° Manager');
  assert.equal(dash.empty, true);
  assert.equal(dash.rooms, 0);
  assert.equal(dash.popup, true);
  const boardPrefs = board.webContents.getLastWebPreferences();
  assert.equal(boardPrefs.sandbox, true);
  assert.equal(boardPrefs.contextIsolation, true);
  assert.equal(boardPrefs.nodeIntegration, false);
  // A second request shows the same window, never a second one.
  app.emit('second-instance', {}, [process.execPath, '--dashboard'], process.cwd());
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/renderer/dashboard.html')).length, 1);
  console.log('SMOKE_OK: real Electron window, sandbox, preload, IPC, CSP, popup blocking, theme, language and dashboard.');
  app.exit(0);
} catch (error) {
  console.error(error);
  app.exit(1);
} finally { clearTimeout(watchdog); }
});
