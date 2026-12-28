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
    programEditor: (() => {
      addProgramSlot();
      const slots = document.querySelectorAll('#room-program-slots fieldset');
      return [slots.length, slots[0].querySelectorAll('input[type="checkbox"]:checked').length,
        slots[0].querySelector('input[name="delta"]').value];
    })(),
    unauthorizedProgram: await window.tado.roomProgramSet(42, 'CLASSIC', 7, []),
    scripts: [typeof renderRooms, typeof updateHistoryCost, typeof renderQuota]
  }))()`);
  assert.deepEqual(result.programEditor, [1, 5, '0.5']);
  assert.equal(result.unauthorizedProgram.error.code, 'NOT_CONNECTED');
  assert.equal(result.title, 'Tado° Manager');
  assert.equal(result.heading, 'Tado° Manager');
  assert.equal(result.loginVisible, true);
  assert.equal(result.nodeAvailable, false);
  assert.deepEqual(result.bridge, ['about', 'autopilot', 'autopilotRange', 'autopilotSet', 'background', 'backgroundSet', 'command', 'connectivity', 'copySchedules', 'deviceStart', 'deviceWait', 'estimate', 'featureRead', 'featureWrite',
    'history', 'historyPower', 'historyProblem', 'historyRanges', 'homeAction', 'homes', 'identify', 'language', 'languageSet', 'live', 'localDiscover', 'localForget', 'localPair', 'localStart', 'localStatus', 'login', 'logout', 'onEvent', 'quota',
    'reconcile', 'reconcileDone', 'roomProgramExport', 'roomProgramGet', 'roomProgramImport', 'roomProgramSet', 'schedule', 'setReserve', 'snapshot', 'startup', 'status', 'theme', 'themeSet', 'traffic', 'trafficDetail',
    'weather']);
  assert.equal(result.aboutButton, result.languageDefault === 'fr' ? 'À propos' : 'About');
  assert.ok(['en', 'fr'].includes(result.languageDefault));
  assert.equal(result.languageInvalid.ok, false);
  assert.equal(result.languageInvalid.error.code, 'INVALID_PARAMETER');
  assert.deepEqual(result.languageFrench, ['fr', 'À propos', 'Se connecter avec tado°', 'FR', 'fr']);
  assert.deepEqual(result.languageEnglish, ['en', 'About', 'Sign in with tado°', 'EN', 'en']);
  const traffic = await win.webContents.executeJavaScript(`(async () => {
    const listed = await window.tado.traffic();
    document.getElementById('traffic-open').click();
    const opened = document.getElementById('traffic').open;
    await new Promise(resolve => setTimeout(resolve, 100));
    const base = { at: 0, target: 'x', incoming: false, status: null, error: null, ms: 5, content: false, quota: null };
    drawTraffic([{ ...base, id: 1e6, channel: 'cloud', operation: 'GET', ok: null }]);
    drawTraffic([{ ...base, id: 1e6 + 1, channel: 'homekit', operation: 'read', ok: true },
      { ...base, id: 1e6, channel: 'cloud', operation: 'GET', ok: false, status: 503, error: 'HTTP_ERROR',
        quota: { used: 1, estimated: false, others: 2, remaining: 84, limit: 100 } }]);
    const rows = [...document.querySelectorAll('.traffic-row')].map(row => [row.dataset.channel, row.querySelector('.traffic-result').textContent, row.querySelector('.traffic-quota').textContent]);
    document.getElementById('traffic').close();
    return { listed: listed.ok && Array.isArray(listed.value), opened, rows };
  })()`);
  assert.deepEqual(traffic, { listed: true, opened: true, rows: [['homekit', 'OK · 5 ms', ''],
    ['cloud', '503 · HTTP_ERROR · 5 ms', 'Quota: 1 · +2 elsewhere · 84 / 100 left']] });
  const ranges = await win.webContents.executeJavaScript(`(async () => {
    const denied = [await window.tado.autopilotRange(42, 7, 20), await window.tado.autopilotRange(42, 7, 20, 'CLASSIC', 0.25)];
    const original = { localMode, activeHome, rooms, lang };
    const state = { settings: { ranges: { '42:7': { min: 19, max: 21 } }, deltas: { '42:7': 1 } }, rangeStates: { '42:7': 'heating' } };
    const idle = { settings: { ranges: {}, deltas: { '42:7': 1 } }, rangeStates: {} };
    try {
      localMode = true;
      activeHome = { id: 42, generation: 'CLASSIC' };
      rooms = [{ id: 7, name: 'Salon', local: true, online: true, controllable: true, current: 20, humidity: 50, power: 'OFF', target: 21,
        scale: { min: 5, max: 25, step: 0.1 } }];
      const rows = ['fr', 'en'].map(language => {
        setLanguage(language);
        drawRooms();
        drawRanges(state);
        const row = document.querySelector('#ap-range-rooms .ap-range-row');
        // The margin is set on the card: a periodic refresh keeps the one being typed, Cancel drops it.
        const card = document.querySelector('#rooms article.room'), input = card.querySelector('.hold input[type="number"]');
        const saved = input.value;
        card.classList.add('flipped');
        input.value = '2';
        input.dispatchEvent(new Event('input'));
        drawRanges(state);
        const draft = [input.value, card.querySelector('.hold-range').textContent];
        card.classList.remove('flipped');
        card.resetHold();
        return { summary: row.querySelector('[role="status"]').textContent, inputs: row.querySelectorAll('input').length, delta: saved, draft, reset: input.value };
      });
      const card = document.querySelector('#rooms article.room');
      const face = () => [card.querySelector('.hold input').checked, card.querySelector('.hold').textContent, card.knob.value,
        card.querySelector('.badge').textContent, card.classList.contains('off')];
      const kept = face();
      drawRanges(idle);
      const free = [card.querySelector('.hold input').checked, card.knob.off, card.querySelector('.hold input').disabled, card.classList.contains('off')];
      card.knob.value = 21.5;
      const turned = card.querySelector('.hold').textContent;
      // Over HomeKit too, a fixed temperature has its duration.
      const local = [card.querySelector('.duration').hidden];
      drawRanges({ settings: { ranges: {}, deltas: {}, fixed: { '42:7': { power: 'ON', celsius: 21 } } }, rangeStates: {} });
      local.push(card.querySelector('.badge').textContent);
      localMode = false;
      activeHome = { id: 42, generation: 'LINE_X' };
      rooms = [
        { id: 7, name: 'Salon', type: 'HEATING', online: true, controllable: true, power: 'ON', target: 20, scale: { min: 5, max: 30, step: 0.1 } },
        { id: 8, name: 'Climatiseur', type: 'AIR_CONDITIONING', online: true, controllable: false },
      ];
      drawRooms();
      drawRanges(idle);
      const cloudCard = document.querySelector('#rooms article.room');
      // The duration applies to a temperature kept as well as to a fixed one.
      const before = cloudCard.querySelector('.duration').hidden;
      cloudCard.querySelector('.hold input').click();
      const cloud = [document.getElementById('ap-ranges').hidden, document.getElementById('ap-range-cloud-hint').hidden,
        [...document.querySelectorAll('#ap-range-rooms .ap-range-row')].map(row => row.dataset.room),
        before, cloudCard.querySelector('.duration').hidden];
      cloudCard.classList.remove('flipped');
      const held = until => drawRanges({ settings: { ranges: { '42:7': { min: 19, max: 21, generation: 'LINE_X', ...until } }, deltas: {} }, rangeStates: {} });
      held({});
      cloud.push(cloudCard.duration.value.mode);
      const end = new Date(); end.setHours(23, 59, 0, 0);
      held({ until: end.getTime() });
      cloud.push(cloudCard.querySelector('.badge').textContent, cloudCard.duration.value.mode);
      // The settings open on what is in force: the slot and its margin, not the threshold sent, then a command by hand.
      const inForce = () => { cloudCard.resetHold(); return [cloudCard.knob.value, cloudCard.querySelector('.hold input').checked,
        cloudCard.querySelector('.hold input[type="number"]').value, cloudCard.duration.value.mode]; };
      const weekly = state => drawRanges({ settings: { ranges: {}, deltas: {}, programs: { '42:7': { generation: activeHome.generation, timeZone: 'UTC',
        slots: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00', celsius: 20.5, delta: 0.8 }] } } }, rangeStates: {}, programStates: { '42:7': state },
        slots: {}, programNext: { '42:7': Date.now() + 18000000 } });
      Object.assign(rooms[0], { manual: true, power: 'ON', target: 23, until: Date.now() + 4800000 });
      weekly('running'); const setting = [inForce()];
      weekly('override'); setting.push(inForce());
      return { denied: denied.map(r => r.error?.code), rows, kept, free, turned, local, cloud, setting };
    } finally {
      ({ localMode, activeHome, rooms } = original);
      setLanguage(original.lang);
      document.getElementById('rooms').replaceChildren();
      drawRanges(null);
    }
  })()`);
  assert.deepEqual(ranges, { denied: ['LOCAL_NOT_CONNECTED', 'INVALID_PARAMETER'], rows: [
    { summary: '19 à 21 °C · Demande de chauffe', inputs: 0, delta: '1', draft: ['2', ' (de 18 à 22 °C)'], reset: '1' },
    { summary: '19 to 21 °C · Heat requested', inputs: 0, delta: '1', draft: ['2', ' (18 to 22 °C)'], reset: '1' },
  ], kept: [true, 'Keep within ±°C (19 to 21 °C)', 20, 'Kept', false], free: [false, true, true, true],
  turned: 'Keep within ±°C (20.5 to 22.5 °C)', local: [false, 'Manual control'], cloud: [false, false, [], false, false, 'MANUAL', 'Kept until 23:59', 'TIMER'],
  setting: [[20.5, true, '0.8', 'NEXT_TIME_BLOCK'], [23, false, '0.5', 'TIMER']] });
  // A history that cannot be written or read is said above the views, and the notice goes away with the problem.
  const notice = await win.webContents.executeJavaScript(`(async () => {
    const answer = await window.tado.historyProblem('2026-12-04'), el = document.getElementById('history-problem'), seen = [el.hidden];
    historyProblem = { write: 'ENOSPC', read: null, day: '2026-12-04' };
    showHistoryProblem();
    seen.push(el.hidden, el.textContent, getComputedStyle(el).display !== 'none');
    historyProblem = null;
    showHistoryProblem();
    return { answer: answer.value, seen: [...seen, el.hidden] };
  })()`);
  assert.deepEqual(notice, { answer: { write: null, read: null },
    seen: [true, false, 'The history could not be saved (disk full): the curves and thresholds will have a gap.', true, true] });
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
