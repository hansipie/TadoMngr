import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Auth, DEVICE } from '../src/auth.mjs';
import { TadoClient, heatingPayload, parseDayReport, reportDate } from '../src/client.mjs';
import { ProtocolError, Transport } from '../src/transport.mjs';

const contract = JSON.parse(await readFile(new URL('./fixtures/contracts.json', import.meta.url)));
// Present only when regenerated locally: the excerpts of the official application are never committed.
const evidence = await readFile(new URL('../docs/evidence/source-excerpts.json', import.meta.url))
  .then(data => JSON.parse(data), () => null);
const jwt = homes => 'synthetic.' + Buffer.from(JSON.stringify({ tado_homes: homes.map(id => ({ id })) })).toString('base64url') + '.not-a-signature';
const token = (access = jwt([42]), extra = {}) => ({
  access_token: access, refresh_token: 'synthetic-refresh-only', token_type: 'Bearer', expires_in: 3600, ...extra,
});
function fixture() {
  const requests = [], responses = [];
  let now = 100000;
  const transport = new Transport({ fetchImpl: async (url, options) => {
    requests.push({ url, ...options });
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(responses.length, 'Unexpected request: test must explicitly supply every response');
    const response = responses.shift();
    if (response instanceof Error) throw response;
    if (typeof response === 'function') return response();
    return response;
  } });
  const auth = new Auth(transport, { now: () => now, random: n => Buffer.alloc(n, 17) });
  const client = new TadoClient(auth, transport);
  function respond(body, status = 200, headers = {}) {
    responses.push(new Response(status === 204 ? null : JSON.stringify(body), { status, headers }));
  }
  async function connect(data = token()) {
    const begin = new URL(auth.begin());
    respond(data);
    await auth.complete(contract.oauth.redirect + '?code=synthetic-code&state=' + begin.searchParams.get('state'));
  }
  return { requests, responses, respond, auth, client, transport, connect, advance: ms => { now += ms; } };
}
const form = request => Object.fromEntries(new URLSearchParams(request.body));
const body = request => request.body === undefined ? undefined : JSON.parse(request.body);
const rejectsCode = (promise, code) => assert.rejects(promise, error => error instanceof ProtocolError && error.code === code);

async function ready(generation) {
  const f = fixture();
  await f.connect();
  if (generation === 'LINE_X') f.respond(contract.lineX.roomsResponse);
  else {
    f.respond(contract.classic.zonesResponse);
    f.respond(contract.classic.statesResponse);
    f.respond(contract.classic.capabilitiesResponse);
  }
  const rooms = await f.client.snapshot(42, generation);
  return { ...f, rooms };
}

// The source reference: fingerprints of the analysed tado° release, kept with the contracts.
const PROVENANCE = { package: 'com.tado', version: '10.12.0',
  xapkSha256: '9356bb7415f459a147797bd5a800d38d71773a4dbccaa09b9474ca466e80f292',
  main: 'ac23bb20e4404b6fc8166812fbfea5647cfbf7ff43cb26ee4b0e13facdefe879',
  config: 'fd933b1710f43f1b83d460a867cc4dc951a949f87e78182ed881b80134d679c4' };
test('golden contracts name the exact tado° release they were transcribed from', () => {
  const p = contract.provenance;
  assert.deepEqual([p.package, p.version, p.xapkSha256, p.sources.main.sha256, p.sources.config.sha256],
    [PROVENANCE.package, PROVENANCE.version, PROVENANCE.xapkSha256, PROVENANCE.main, PROVENANCE.config]);
  assert.ok(p.excerpts.length > 0);
});

/* The excerpts of the official application are not in the repository. Regenerated locally from the same XAPK
   (scripts/extract-evidence.py), they are checked against the contracts; otherwise this test is skipped. */
test('locally extracted excerpts match the contracts', { skip: !evidence && 'no local docs/evidence/source-excerpts.json' }, () => {
  assert.equal(evidence.package, PROVENANCE.package);
  assert.equal(evidence.version, PROVENANCE.version);
  assert.equal(evidence.xapkSha256, PROVENANCE.xapkSha256);
  assert.equal(evidence.sources.main.sha256, PROVENANCE.main);
  assert.equal(evidence.sources.config.sha256, PROVENANCE.config);
  for (const key of contract.provenance.excerpts) assert.ok(evidence.excerpts[key]?.text);
  assert.ok(evidence.excerpts.pkce.text.includes('scope=`home.user offline_access`'));
  assert.ok(evidence.excerpts.classic.text.includes('/zones/${t}/overlay'));
  assert.ok(evidence.excerpts['line-x'].text.includes('/rooms/${e}/manualControl'));
  assert.ok(evidence.excerpts.homes.text.includes('tado_homes'));
  assert.ok(evidence.excerpts.celsius.text.includes('return{celsius:t}'));
});

test('OAuth authorization uses PKCE S256, state, exact public client and redirect', async () => {
  const f = fixture();
  const url = new URL(f.auth.begin());
  assert.equal(url.origin + url.pathname, contract.oauth.authorize);
  const params = Object.fromEntries(url.searchParams);
  assert.deepEqual(Object.keys(params).sort(), ['client_id', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'redirect_uri'].sort());
  assert.equal(params.scope, contract.oauth.scope);
  assert.equal(params.client_id, contract.oauth.clientId);
  assert.equal(params.redirect_uri, contract.oauth.redirect);
  assert.equal(params.response_type, 'code');
  assert.equal(params.code_challenge_method, 'S256');
  f.respond(token());
  await f.auth.complete(contract.oauth.redirect + '?code=code%2B%26%3D&state=' + params.state);
  assert.equal(f.requests[0].url, contract.oauth.token);
  assert.equal(f.requests[0].method, 'POST');
  assert.deepEqual(f.requests[0].headers, { 'Content-Type': 'application/x-www-form-urlencoded' });
  const data = form(f.requests[0]);
  assert.equal(data.code_verifier.length, 128);
  assert.equal(createHash('sha256').update(data.code_verifier).digest('base64url'), params.code_challenge);
  assert.deepEqual(data, { client_id: contract.oauth.clientId, grant_type: 'authorization_code', scope: contract.oauth.scope,
    code: 'code+&=', code_verifier: data.code_verifier, redirect_uri: contract.oauth.redirect });
  assert.ok(!f.requests[0].body.includes('client_secret'));
  assert.deepEqual(await f.auth.homeIds(), [42]);
});

test('production PKCE generates a fresh verifier and state for each login', () => {
  const auth = new Auth(new Transport());
  const first = new URL(auth.begin()).searchParams, second = new URL(auth.begin()).searchParams;
  assert.notEqual(first.get('state'), second.get('state'));
  assert.notEqual(first.get('code_challenge'), second.get('code_challenge'));
});

test('callback rejects origin/path confusion, wrong state, duplicate parameters, expiry and replay', async () => {
  const f = fixture();
  const state = new URL(f.auth.begin()).searchParams.get('state');
  for (const url of [
    'https://app.tado.com.evil/fr/auth/authorize?code=x&state=' + state,
    'http://app.tado.com/fr/auth/authorize?code=x&state=' + state,
    contract.oauth.redirect + '/extra?code=x&state=' + state,
    contract.oauth.redirect + '?code=x&state=wrong',
    contract.oauth.redirect + '?code=x&state=' + state + '&state=' + state,
    contract.oauth.redirect + '?code=x&state=' + state + '#fragment',
  ]) await rejectsCode(f.auth.complete(url), 'INVALID_CALLBACK');
  assert.equal(f.requests.length, 0);
  f.advance(300001);
  await rejectsCode(f.auth.complete(contract.oauth.redirect + '?code=x&state=' + state), 'INVALID_CALLBACK');
  await f.connect();
  await rejectsCode(f.auth.complete(contract.oauth.redirect + '?code=x&state=' + state), 'INVALID_CALLBACK');
  const g = fixture(), state2 = new URL(g.auth.begin()).searchParams.get('state');
  await rejectsCode(g.auth.complete(contract.oauth.redirect + '?code=x&code=y&state=' + state2), 'INVALID_CALLBACK');
  assert.equal(g.requests.length, 0);
});

test('OAuth denial and malformed token are fail-closed and single-use', async () => {
  const f = fixture(), state = new URL(f.auth.begin()).searchParams.get('state');
  await rejectsCode(f.auth.complete(contract.oauth.redirect + '?error=access_denied&state=' + state), 'LOGIN_DENIED');
  assert.equal(f.auth.connected, false);
  for (const invalid of [null, {}, token('', {}), token(jwt([42]), { expires_in: -1 }), token(jwt([42]), { token_type: 'Basic' })]) {
    await rejectsCode(f.connect(invalid), 'INVALID_TOKEN');
    assert.equal(f.auth.connected, false);
  }
});

test('expiry refresh is single-flight, form encoded, and rotates the refresh token', async () => {
  const f = fixture(); await f.connect(); f.advance(3590000);
  f.respond(token(jwt([42]), { refresh_token: 'rotated+&=' }));
  const values = await Promise.all([f.auth.access(), f.auth.access(), f.auth.access()]);
  assert.equal(values.length, 3); assert.equal(f.requests.length, 2);
  assert.deepEqual(form(f.requests[1]), { client_id: contract.oauth.clientId, grant_type: 'refresh_token', refresh_token: 'synthetic-refresh-only' });
  f.advance(3590000); f.respond(token()); await f.auth.access();
  assert.equal(form(f.requests[2]).refresh_token, 'rotated+&=');
});

test('missing replacement refresh token preserves the previous token', async () => {
  const f = fixture(); await f.connect(); f.advance(3590000);
  f.respond(token(jwt([42]), { refresh_token: undefined })); await f.auth.access();
  f.advance(3590000); f.respond(token()); await f.auth.access();
  assert.equal(form(f.requests.at(-1)).refresh_token, 'synthetic-refresh-only');
});

test('logout during an in-flight login cannot resurrect the session', async () => {
  const f = fixture(); const state = new URL(f.auth.begin()).searchParams.get('state');
  let resolve;
  f.responses.push(() => new Promise(done => { resolve = done; }));
  const pending = f.auth.complete(contract.oauth.redirect + '?code=x&state=' + state);
  f.auth.logout(); resolve(new Response(JSON.stringify(token())));
  await rejectsCode(pending, 'SESSION_CHANGED'); assert.equal(f.auth.connected, false);
});

test('logout during an in-flight refresh cannot resurrect the session', async () => {
  const f = fixture(); await f.connect(); f.advance(3590000);
  let resolve;
  f.responses.push(() => new Promise(done => { resolve = done; }));
  const pending = f.auth.access(); f.auth.logout(); resolve(new Response(JSON.stringify(token())));
  await rejectsCode(pending, 'SESSION_CHANGED'); assert.equal(f.auth.connected, false);
});

test('invalid grant clears the session, while a transient refresh failure does not', async () => {
  const f = fixture(); await f.connect(); f.advance(3590000);
  f.respond({ error: 'invalid_grant', secret: 'must-not-leak' }, 400);
  await assert.rejects(f.auth.access(), error => error.status === 400 && !error.message.includes('must-not-leak'));
  assert.equal(f.auth.connected, false);
  await f.connect(); f.advance(3590000); f.respond({}, 503);
  await assert.rejects(f.auth.access()); assert.equal(f.auth.connected, true);
});

test('home discovery uses tado_homes and loads exact v2 details with Bearer', async () => {
  const f = fixture(); await f.connect();
  f.respond({ id: 42, name: 'Maison test', generation: 'LINE_X' });
  assert.deepEqual(await f.client.homes(), [{ id: 42, name: 'Maison test', generation: 'LINE_X' }]);
  const request = f.requests.at(-1);
  assert.equal(request.url, contract.classic.home); assert.equal(request.method, 'GET');
  assert.deepEqual(request.headers, { Accept: 'application/json', Authorization: 'Bearer ' + jwt([42]) });
  assert.equal(request.body, undefined);
});

test('classic snapshot uses zones, zoneStates and heating capabilities', async () => {
  const f = await ready('CLASSIC');
  assert.deepEqual(f.requests.slice(1).map(r => r.url), [contract.classic.zones, contract.classic.states, contract.classic.capabilities]);
  assert.equal(f.rooms[0].current, 19.5); assert.equal(f.rooms[0].target, 20);
  assert.equal(f.rooms[0].humidity, 48); assert.equal(f.rooms[0].controllable, true);
});

test('X snapshot uses hops rooms, not classic zones, with observed fixed scale', async () => {
  const f = await ready('LINE_X');
  assert.equal(f.requests[1].url, contract.lineX.rooms);
  assert.equal(f.rooms[0].current, 19.5); assert.equal(f.rooms[0].controllable, true);
  assert.deepEqual(f.rooms[0].scale, { min: 5, max: 30, step: 0.1 });
});

test('each snapshot announces its rooms once', async () => {
  for (const generation of ['CLASSIC', 'LINE_X']) {
    const f = await ready(generation), heard = [];
    f.client.onRooms = (home, rooms) => heard.push([home, rooms]);
    f.respond(generation === 'LINE_X' ? contract.lineX.roomsResponse : contract.classic.zonesResponse);
    if (generation === 'CLASSIC') f.respond(contract.classic.statesResponse);
    const rooms = await f.client.snapshot(42, generation);
    assert.deepEqual(heard, [[42, rooms]]);
  }
});

test('cloud range reads reuse classic room metadata and a stopped command sends nothing', async () => {
  const f = await ready('CLASSIC');
  const before = f.requests.length;
  const heard = [];
  f.client.onRooms = (home, rooms) => { heard.push([home, rooms[0].heatingPower]); throw new Error('listener'); };
  const expiry = '2026-12-09T15:00:00Z';
  f.respond({ zoneStates: { 7: { tadoMode: 'AWAY', link: { state: 'ONLINE' },
    sensorDataPoints: { insideTemperature: { celsius: 21 } }, setting: { power: 'OFF' },
    activityDataPoints: { heatingPower: { percentage: 37 } },
    overlay: { termination: { projectedExpiry: expiry } } } } });
  assert.deepEqual(f.client.cost('rangeSnapshot', [42, 'CLASSIC']), { requests: 1, atLeast: false });
  const [room] = await f.client.rangeSnapshot(42, 'CLASSIC');
  assert.equal(room.current, 21);
  assert.equal(room.power, 'OFF');
  assert.equal(room.heatingPower, 37, 'not the one of the previous reading');
  assert.deepEqual(heard, [[42, 37]], 'announced once; a failing listener does not fail the reading');
  assert.equal(room.until, Date.parse(expiry));
  assert.equal(room.away, true);
  assert.equal(room.controllable, true);
  await f.client.command(42, 'CLASSIC', 7, { action: 'set', power: 'ON', temperature: 22, mode: 'TIMER', seconds: 5400 }, () => false);
  assert.deepEqual(f.requests.slice(before).map(request => request.url), [contract.classic.states]);
});

test('the presence of a tado° X home comes from its state; a refusal leaves it unknown', async () => {
  const f = await ready('LINE_X');
  f.respond({ presence: 'AWAY' });
  assert.equal(await f.client.away(42), true);
  assert.equal(f.requests.at(-1).url, 'https://my.tado.com/api/v2/homes/42/state');
  f.respond({}, 404);
  assert.equal(await f.client.away(42), null);
  f.respond({}, 503);
  await assert.rejects(f.client.away(42));
});

for (const generation of ['CLASSIC', 'LINE_X']) {
  const spec = generation === 'CLASSIC' ? contract.classic : contract.lineX;
  for (const [mode, key] of [['TIMER', 'heatingTimer'], ['MANUAL', 'heatingManual'], ['NEXT_TIME_BLOCK', 'heatingNext']]) {
    test(generation + ' ' + mode + ' matches golden method, endpoint, units and body', async () => {
      const f = await ready(generation); f.respond(null, 204);
      await f.client.command(42, generation, 7, { action: 'set', power: 'ON', temperature: 21.5, mode, seconds: 3600 });
      const request = f.requests.at(-1);
      assert.equal(request.url, generation === 'CLASSIC' ? spec.overlay : spec.manualControl);
      assert.equal(request.method, generation === 'CLASSIC' ? 'PUT' : 'POST');
      assert.equal(request.headers['Content-Type'], 'application/json');
      assert.equal(request.headers.Authorization, 'Bearer ' + jwt([42]));
      assert.deepEqual(body(request), spec[key]);
    });
  }
  test(generation + ' OFF and resume match golden payload, including null vs absent fields', async () => {
    const f = await ready(generation); f.respond(null, 204);
    await f.client.command(42, generation, 7, { action: 'set', power: 'OFF', mode: 'MANUAL' });
    assert.deepEqual(body(f.requests.at(-1)), spec.off);
    f.respond(null, 204); await f.client.command(42, generation, 7, { action: 'resume' });
    const resume = f.requests.at(-1);
    assert.equal(resume.method, generation === 'CLASSIC' ? 'DELETE' : 'POST');
    assert.equal(resume.url, generation === 'CLASSIC' ? spec.overlay : spec.resumeSchedule);
    assert.deepEqual(body(resume), generation === 'CLASSIC' ? undefined : {});
  });
  test(generation + ' actuator writes never replay automatically on 401, 429, 503 or network error', async () => {
    const f = await ready(generation);
    for (const status of [401, 429, 503, 'network']) {
      const count = f.requests.length;
      if (status === 'network') f.responses.push(new TypeError('secret URL'));
      else f.respond({ secret: 'do-not-echo' }, status);
      await assert.rejects(f.client.command(42, generation, 7, { action: 'set', power: 'ON', temperature: 20, mode: 'MANUAL' }));
      assert.equal(f.requests.length, count + 1);
    }
  });
}

// Home-wide actions: community-documented endpoints (not in the golden contracts), one request each.
test('CLASSIC home actions: one overlay request for every controllable heating room, presence lock', async () => {
  const f = await ready('CLASSIC');
  const heating = f.rooms.filter(r => r.type === 'HEATING' && r.controllable);
  assert.ok(heating.length);
  f.respond(null, 204);
  const off = await f.client.homeAction(42, 'CLASSIC', 'off');
  let request = f.requests.at(-1);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://my.tado.com/api/v2/homes/42/overlay');
  assert.deepEqual(body(request), { overlays: heating.map(r => ({ room: String(r.id),
    overlay: { setting: { type: 'HEATING', power: 'OFF' }, termination: { typeSkillBasedApp: 'MANUAL' } } })) });
  assert.deepEqual(off.rooms.map(r => r.id), heating.map(r => r.id));
  f.respond(null, 204);
  const boost = await f.client.homeAction(42, 'CLASSIC', 'boost');
  request = f.requests.at(-1);
  assert.deepEqual(body(request).overlays[0].overlay, { setting: { type: 'HEATING', power: 'ON', temperature: { celsius: heating[0].scale.max } },
    termination: { typeSkillBasedApp: 'TIMER', durationInSeconds: 1800 } });
  assert.equal(boost.rooms[0].celsius, heating[0].scale.max);
  f.respond(null, 204);
  await f.client.homeAction(42, 'CLASSIC', 'resume');
  request = f.requests.at(-1);
  assert.equal(request.method, 'DELETE');
  assert.equal(request.url, 'https://my.tado.com/api/v2/homes/42/overlay?rooms=' + heating.map(r => r.id).join(','));
  assert.equal(request.body, undefined);
  for (const [kind, presence] of [['away', 'AWAY'], ['home', 'HOME']]) {
    f.respond(null, 204);
    await f.client.homeAction(42, 'CLASSIC', kind);
    request = f.requests.at(-1);
    assert.equal(request.method, 'PUT');
    assert.equal(request.url, 'https://my.tado.com/api/v2/homes/42/presenceLock');
    assert.deepEqual(body(request), { homePresence: presence });
  }
});

test('LINE_X home actions use the quick actions', async () => {
  const f = await ready('LINE_X');
  for (const [kind, quick] of [['off', 'allOff'], ['resume', 'resumeSchedule'], ['boost', 'boost']]) {
    f.respond(null, 204);
    await f.client.homeAction(42, 'LINE_X', kind);
    const request = f.requests.at(-1);
    assert.equal(request.method, 'POST');
    assert.equal(request.url, 'https://hops.tado.com/homes/42/quickActions/' + quick);
    assert.deepEqual(body(request), {});
  }
});

test('confirmations name the home and the room, falling back on their numbers', async () => {
  const f = await ready('CLASSIC');
  const room = f.rooms[0];
  assert.deepEqual(f.client.names(42, 'CLASSIC', room.id), { home: 'Maison 42', room: room.name });
  assert.deepEqual(f.client.names(42, 'CLASSIC', 999), { home: 'Maison 42', room: 'Pièce 999' });
  assert.deepEqual(f.client.names(42, 'CLASSIC'), { home: 'Maison 42', room: null });
  f.respond({ id: 42, name: 'Chez nous', generation: 'PRE_LINE_X' });
  await f.client.homes();
  assert.equal(f.client.names(42, 'CLASSIC', room.id).home, 'Chez nous');
});

test('snapshots give the end of a manual command and the presence a classic zone applies', async () => {
  const f = fixture(); await f.connect();
  const states = structuredClone(contract.classic.statesResponse);
  Object.assign(states.zoneStates['7'], { tadoMode: 'AWAY',
    overlay: { termination: { type: 'TIMER', projectedExpiry: '2030-01-01T10:30:00Z' } } });
  f.respond(contract.classic.zonesResponse); f.respond(states); f.respond(contract.classic.capabilitiesResponse);
  const [room] = await f.client.snapshot(42, 'CLASSIC');
  assert.equal(room.until, Date.parse('2030-01-01T10:30:00Z'));
  assert.equal(room.away, true);
  const x = fixture(); await x.connect();
  x.respond([{ ...contract.lineX.roomsResponse[0], manualControlTermination: { type: 'TIMER', projectedExpiry: '2030-01-01T11:00:00Z' } }]);
  const [xRoom] = await x.client.snapshot(42, 'LINE_X');
  assert.equal(xRoom.until, Date.parse('2030-01-01T11:00:00Z'));
  assert.equal(xRoom.away, undefined);
});

test('classic snapshots list each room\'s devices from the zones, without another request', async () => {
  const f = fixture(); await f.connect();
  const zones = structuredClone(contract.classic.zonesResponse);
  zones[0].devices = [
    { deviceType: 'VA02', serialNo: 'VA1234567890', currentFwVersion: '57.4', batteryState: 'LOW',
      connectionState: { value: false, timestamp: '2030-01-01T09:00:00Z' }, duties: ['ZONE_LEADER', 'ZONE_DRIVER'],
      childLockEnabled: true, mountingState: { value: 'CALIBRATED' }, characteristics: { capabilities: ['INSIDE_TEMPERATURE_MEASUREMENT', 'IDENTIFY'] } },
    { deviceType: 'RU02', serialNo: 'RU0987654321', batteryState: 'NORMAL', connectionState: { value: true }, duties: ['ZONE_UI'] },
    { deviceType: 'VA02', serialNo: 'not a serial', duties: [] },
  ];
  f.respond(zones); f.respond(contract.classic.statesResponse); f.respond(contract.classic.capabilitiesResponse);
  const [room] = await f.client.snapshot(42, 'CLASSIC');
  assert.equal(f.requests.length, 4);
  assert.deepEqual(room.devices, [
    { serial: 'VA1234567890', type: 'VA02', firmware: '57.4', battery: 'LOW', connected: false,
      lastSeen: Date.parse('2030-01-01T09:00:00Z'), leader: true, ui: false, childLock: true, mounted: 'CALIBRATED', identify: true },
    { serial: 'RU0987654321', type: 'RU02', firmware: null, battery: 'NORMAL', connected: true,
      lastSeen: null, leader: false, ui: true, childLock: null, mounted: null, identify: false },
  ]);
  // Blink: only a listed device that can identify itself, one POST without body.
  f.respond(null, 204);
  assert.deepEqual(await f.client.identify(42, 'CLASSIC', 'VA1234567890'), { identified: true });
  const request = f.requests.at(-1);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://my.tado.com/api/v2/devices/VA1234567890/identify');
  assert.equal(request.body, undefined);
  const count = f.requests.length;
  await rejectsCode(f.client.identify(42, 'CLASSIC', 'RU0987654321'), 'UNSUPPORTED_DEVICE_ACTION');
  await rejectsCode(f.client.identify(42, 'CLASSIC', 'VA0000000000'), 'DEVICE_NOT_ALLOWED');
  await rejectsCode(f.client.identify(42, 'CLASSIC', '../me'), 'INVALID_DEVICE');
  await rejectsCode(f.client.identify(43, 'CLASSIC', 'VA1234567890'), 'HOME_NOT_ALLOWED');
  assert.equal(f.requests.length, count);
});

test('home actions validate before sending and never replay', async () => {
  const f = await ready('CLASSIC');
  const count = f.requests.length;
  await rejectsCode(f.client.homeAction(42, 'CLASSIC', 'explode'), 'INVALID_COMMAND');
  await rejectsCode(f.client.homeAction(43, 'CLASSIC', 'off'), 'HOME_NOT_ALLOWED');
  assert.equal(f.requests.length, count);
  f.respond({ secret: 'do-not-echo' }, 401);
  await assert.rejects(f.client.homeAction(42, 'CLASSIC', 'off'));
  assert.equal(f.requests.length, count + 1);
  const g = fixture(); await g.connect();
  await rejectsCode(g.client.homeAction(42, 'CLASSIC', 'off'), 'SNAPSHOT_REQUIRED');
});

test('GET 401 refreshes once and attaches the new token', async () => {
  const f = fixture(); await f.connect();
  f.respond({}, 401); f.respond(token('new-synthetic-access')); f.respond({ name: 'Test' });
  assert.equal((await f.client.homes())[0].id, 42);
  assert.equal(f.requests.length, 4);
  assert.equal(f.requests[2].url, contract.oauth.token);
  assert.equal(f.requests[3].headers.Authorization, 'Bearer new-synthetic-access');
});

test('GET repeated 401 stops after a single retry', async () => {
  const f = fixture(); await f.connect();
  f.respond({}, 401); f.respond(token()); f.respond({}, 401);
  await assert.rejects(f.client.homes(), error => error.status === 401);
  assert.equal(f.requests.length, 4);
});

test('IDs, home membership, unknown rooms, bounds and duration fail before transmission', async () => {
  const f = await ready('CLASSIC'), count = f.requests.length;
  for (const invalid of ['42/../../', 0, -1, 1.5, NaN, Infinity]) {
    await rejectsCode(f.client.snapshot(invalid, 'CLASSIC'), 'INVALID_ID');
  }
  await rejectsCode(f.client.snapshot(43, 'CLASSIC'), 'HOME_NOT_ALLOWED');
  await rejectsCode(f.client.snapshot(42, 'other'), 'INVALID_GENERATION');
  await rejectsCode(f.client.command(42, 'CLASSIC', 99, { action: 'resume' }), 'ROOM_NOT_CONTROLLABLE');
  const command = { action: 'set', power: 'ON', temperature: 20, mode: 'TIMER', seconds: 3600 };
  for (const temperature of [4, 26, 20.05, NaN, Infinity, '21']) {
    await rejectsCode(f.client.command(42, 'CLASSIC', 7, { ...command, temperature }), 'INVALID_TEMPERATURE');
  }
  for (const seconds of [0, -1, 86401, 1.5, '3600']) {
    await rejectsCode(f.client.command(42, 'CLASSIC', 7, { ...command, seconds }), 'INVALID_DURATION');
  }
  await rejectsCode(f.client.command(42, 'CLASSIC', 7, { ...command, mode: 'bad' }), 'INVALID_TERMINATION');
  assert.equal(f.requests.length, count);
});

test('offline, unsupported and capability-less rooms are read-only', async () => {
  for (const kind of ['offline', 'unsupported', 'missing-capabilities']) {
    const f = fixture(); await f.connect();
    const zones = structuredClone(contract.classic.zonesResponse), states = structuredClone(contract.classic.statesResponse);
    if (kind === 'unsupported') zones[0].type = 'UNKNOWN_FUTURE_TYPE';
    if (kind === 'offline') states.zoneStates[7].link.state = 'OFFLINE';
    f.respond(zones); f.respond(states);
    if (kind !== 'unsupported') f.respond(kind === 'missing-capabilities' ? {} : contract.classic.capabilitiesResponse);
    assert.equal((await f.client.snapshot(42, 'CLASSIC'))[0].controllable, false);
    await rejectsCode(f.client.command(42, 'CLASSIC', 7, { action: 'resume' }), 'ROOM_NOT_CONTROLLABLE');
  }
});

test('empty homes and empty room lists are valid; malformed collections fail explicitly', async () => {
  const f = fixture(); await f.connect(token(jwt([])));
  assert.deepEqual(await f.client.homes(), []);
  const g = fixture(); await g.connect();
  g.respond([]); assert.deepEqual(await g.client.snapshot(42, 'LINE_X'), []);
  g.respond({ rooms: [] }); await rejectsCode(g.client.snapshot(42, 'LINE_X'), 'INVALID_RESPONSE');
  g.respond([]); g.respond({}); await rejectsCode(g.client.snapshot(42, 'CLASSIC'), 'INVALID_RESPONSE');
  // A token without tado_homes falls back to GET /me; a malformed account answer still fails closed.
  const h = fixture(); await h.connect(token('opaque-token'));
  h.respond({ homes: 'none' });
  await rejectsCode(h.auth.homeIds(), 'INVALID_HOME_CLAIMS');
  assert.equal(h.requests.at(-1).url, 'https://my.tado.com/api/v2/me');
});

test('transport accepts 204/empty and rejects malformed JSON without echoing response', async () => {
  const f = fixture();
  f.respond(null, 204); assert.equal(await f.transport.send('https://unused.invalid'), null);
  f.responses.push(new Response('')); assert.equal(await f.transport.send('https://unused.invalid'), null);
  f.responses.push(new Response('not json with secret'));
  await rejectsCode(f.transport.send('https://unused.invalid'), 'INVALID_JSON');
});

test('HTTP errors redact bodies, URLs and credentials; 429 preserves only numeric retry-after', async () => {
  const f = fixture();
  f.respond({ secret: 'SENSITIVE' }, 429, { 'retry-after': '60' });
  await assert.rejects(f.transport.send('https://unused.invalid?token=SENSITIVE'), error => {
    assert.equal(error.code, 'RATE_LIMITED'); assert.equal(error.retryAfter, 60);
    assert.ok(!JSON.stringify(error).includes('SENSITIVE')); assert.ok(!error.stack.includes('SENSITIVE'));
    return true;
  });
  f.respond({}, 429, { 'retry-after': 'not-a-number' });
  await assert.rejects(f.transport.send('https://unused.invalid'), error => error.retryAfter === null);
});

test('timeout/network failures are bounded and redacted, with no retry', async () => {
  const f = fixture();
  f.responses.push(new DOMException('secret data', 'TimeoutError'));
  await rejectsCode(f.transport.send('https://unused.invalid'), 'TIMEOUT');
  f.responses.push(new TypeError('secret data'));
  await rejectsCode(f.transport.send('https://unused.invalid'), 'NETWORK_ERROR');
  assert.equal(f.requests.length, 2);
});

test('transport aborts a genuinely pending request at its deadline', async () => {
  let calls = 0;
  const transport = new Transport({ timeoutMs: 5, fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
    calls++;
    const fallback = setTimeout(() => resolve(new Response('{}')), 1000);
    signal.addEventListener('abort', () => { clearTimeout(fallback); reject(signal.reason); }, { once: true });
  }) });
  await rejectsCode(transport.send('https://unused.invalid'), 'TIMEOUT');
  assert.equal(calls, 1);
});

test('home claims are filtered and deduplicated without becoming server authorization', async () => {
  const f = fixture(); await f.connect(token(jwt([42, 42, -1, 0, '42', 1.5])));
  assert.deepEqual(await f.auth.homeIds(), [42]);
  const g = fixture(); await g.connect(token(jwt([42]), { refresh_token: null, expires_in: 1 }));
  await rejectsCode(g.auth.access(), 'LOGIN_REQUIRED');
});

test('logout denies further requests and public status reveals no token fields', async () => {
  const f = await ready('CLASSIC');
  assert.equal(JSON.stringify(f.auth).includes('synthetic-refresh-only'), false);
  const count = f.requests.length; f.auth.logout(); f.client.clear();
  await rejectsCode(f.client.homes(), 'NOT_CONNECTED');
  await rejectsCode(f.client.command(42, 'CLASSIC', 7, { action: 'resume' }), 'NOT_CONNECTED');
  assert.equal(f.requests.length, count);
});

test('payload builders reject unsupported generations/power', () => {
  assert.throws(() => heatingPayload('UNKNOWN', {}), { code: 'INVALID_GENERATION' });
  assert.throws(() => heatingPayload('CLASSIC', { power: 'BOOST' }), { code: 'INVALID_POWER' });
});

const dayReport = {
  interval: { from: '2026-12-01T23:00:00.000Z', to: '2026-12-02T23:00:00.000Z' },
  measuredData: {
    insideTemperature: { dataPoints: [
      { timestamp: '2026-12-02T08:00:00.000Z', value: { celsius: 19.4 } },
      { timestamp: '2026-12-02T07:45:00.000Z', value: { celsius: 19.1 } },
      { timestamp: 'garbage', value: { celsius: 30 } },
      { timestamp: '2026-12-02T08:15:00.000Z', value: {} },
    ] },
    humidity: { dataPoints: [{ timestamp: '2026-12-02T08:00:00.000Z', value: 0.48 }] },
  },
  settings: { dataIntervals: [
    { from: '2026-12-02T06:00:00.000Z', to: '2026-12-02T09:00:00.000Z', value: { power: 'ON', temperature: { celsius: 20 } } },
    { from: '2026-12-02T09:00:00.000Z', to: '2026-12-02T10:00:00.000Z', value: { power: 'OFF' } },
    { from: '2026-12-02T10:00:00.000Z', to: '2026-12-02T09:30:00.000Z', value: { power: 'ON', temperature: { celsius: 21 } } },
  ] },
  callForHeat: { dataIntervals: [
    { from: '2026-12-02T07:00:00.000Z', to: '2026-12-02T08:00:00.000Z', value: 'MEDIUM' },
    { from: '2026-12-02T08:00:00.000Z', to: '2026-12-02T09:00:00.000Z', value: 'UNKNOWN' },
  ] },
};
const NOW = new Date(2026, 11, 3, 12);

test('dayReport is normalized: sorted points, percent humidity, OFF as null, malformed entries dropped', () => {
  const r = parseDayReport(dayReport);
  assert.equal(r.from, Date.parse('2026-12-01T23:00:00.000Z'));
  assert.deepEqual(r.temperature.map(p => p[1]), [19.1, 19.4]);
  assert.deepEqual(r.humidity.map(p => p[1]), [48]);
  assert.deepEqual(r.target.map(i => i.value), [20, null]);
  assert.deepEqual(r.heat.map(i => i.value), [2]);
  assert.deepEqual(parseDayReport({}).temperature, []);
  for (const invalid of [null, [], 'x']) assert.throws(() => parseDayReport(invalid), e => e.code === 'INVALID_RESPONSE');
});

test('report dates must be real, past or today, and within the history window', () => {
  assert.equal(reportDate('2026-12-03', NOW), '2026-12-03');
  for (const bad of ['2026-12-04', '2026-02-30', '2025-11-01', '2026-1-01', '../x', 20261201, undefined]) {
    assert.throws(() => reportDate(bad, NOW), e => e.code === 'INVALID_DATE');
  }
});

test('history reads one v2 dayReport per heating room and caches past days only', async () => {
  const f = await ready('CLASSIC');
  const before = f.requests.length;
  f.respond(dayReport);
  const [room] = await f.client.history(42, 'CLASSIC', '2026-12-02', NOW);
  assert.equal(f.requests.length, before + 1);
  assert.equal(f.requests.at(-1).url, contract.classic.zones.replace(/\/zones$/, '/zones/' + f.rooms[0].id + '/dayReport?date=2026-12-02'));
  assert.equal(f.requests.at(-1).method, 'GET');
  assert.equal(room.id, f.rooms[0].id); assert.equal(room.temperature.length, 2);
  await f.client.history(42, 'CLASSIC', '2026-12-02', NOW);
  assert.equal(f.requests.length, before + 1, 'past day served from memory');
  f.respond(dayReport); f.respond(dayReport);
  await f.client.history(42, 'CLASSIC', '2026-12-03', NOW);
  await f.client.history(42, 'CLASSIC', '2026-12-03', NOW);
  assert.equal(f.requests.length, before + 3, 'today is always re-read');
});

test('history validates before sending and stops on quota, keeps room-local refusals', async () => {
  const f = fixture(); await f.connect();
  await rejectsCode(f.client.history(42, 'CLASSIC', '2026-12-02', NOW), 'SNAPSHOT_REQUIRED');
  await rejectsCode(f.client.history(7, 'CLASSIC', '2026-12-02', NOW), 'HOME_NOT_ALLOWED');
  const g = await ready('CLASSIC'), sent = g.requests.length;
  await rejectsCode(g.client.history(42, 'CLASSIC', '2027-01-01', NOW), 'INVALID_DATE');
  await rejectsCode(g.client.history(42, 'OTHER', '2026-12-02', NOW), 'INVALID_GENERATION');
  assert.equal(g.requests.length, sent);
  g.respond({}, 404);
  const [room] = await g.client.history(42, 'CLASSIC', '2026-12-02', NOW);
  assert.equal(room.error, 'HTTP_ERROR'); assert.equal(room.status, 404);
  g.respond({}, 429, { 'retry-after': '60' });
  await assert.rejects(g.client.history(42, 'CLASSIC', '2026-12-01', NOW), e => e.status === 429);
  g.client.clear();
  await rejectsCode(g.client.history(42, 'CLASSIC', '2026-12-02', NOW), 'SNAPSHOT_REQUIRED');
});

test('dayReport extras: probe connection, room mode stripes, outdoor weather and day length', () => {
  const r = parseDayReport({
    hoursInDay: 23,
    measuredData: { measuringDeviceConnected: { dataIntervals: [
      { from: '2026-03-29T00:00:00Z', to: '2026-03-29T10:00:00Z', value: true },
      { from: '2026-03-29T10:00:00Z', to: '2026-03-29T11:00:00Z', value: false },
      { from: '2026-03-29T11:00:00Z', to: '2026-03-29T12:00:00Z', value: 'no' },
    ] } },
    stripes: { dataIntervals: [
      { from: '2026-03-29T00:00:00Z', to: '2026-03-29T08:00:00Z', value: { stripeType: 'HOME' } },
      { from: '2026-03-29T08:00:00Z', to: '2026-03-29T09:00:00Z', value: { stripeType: 'OPEN_WINDOW_DETECTED' } },
      { from: '2026-03-29T09:00:00Z', to: '2026-03-29T10:00:00Z', value: { stripeType: 'SOMETHING_NEW' } },
      { from: '2026-03-29T10:00:00Z', to: '2026-03-29T11:00:00Z', value: {} },
    ] },
    weather: {
      condition: { dataIntervals: [
        { from: '2026-03-29T00:00:00Z', to: '2026-03-29T06:00:00Z', value: { state: 'NIGHT_CLEAR', temperature: { celsius: 4.2 } } },
        { from: '2026-03-29T06:00:00Z', to: '2026-03-29T12:00:00Z', value: { state: 'UNKNOWN_SKY', temperature: {} } },
      ] },
      sunny: { dataIntervals: [{ from: '2026-03-29T08:00:00Z', to: '2026-03-29T12:00:00Z', value: true }] },
    },
  });
  assert.equal(r.hoursInDay, 23);
  assert.deepEqual(r.connected.map(i => i.value), [true, false]);
  assert.deepEqual(r.stripes.map(i => i.value), ['HOME', 'OPEN_WINDOW_DETECTED', 'OTHER']);
  assert.deepEqual(r.weather.condition.map(i => i.value), [{ state: 'NIGHT_CLEAR', celsius: 4.2 }, { state: null, celsius: null }]);
  assert.deepEqual(r.weather.sunny.map(i => i.value), [true]);
  assert.equal(parseDayReport({ hoursInDay: 99 }).hoursInDay, null);
  assert.deepEqual(parseDayReport({}).weather, { condition: [], sunny: [] });
});

// ---- Device code flow (tado° third-party flow) ----
function deviceFixture() {
  const f = fixture();
  let now = 500000;
  const slept = [];
  const auth = new Auth(f.transport, { now: () => now, sleep: async ms => { slept.push(ms); now += ms; } });
  return { ...f, auth, slept, client: new TadoClient(auth, f.transport), advance: ms => { now += ms; } };
}
const deviceStart = (extra = {}) => ({ device_code: 'synthetic-device-code', user_code: '7BQ5ZQ', expires_in: 300, interval: 5,
  verification_uri: DEVICE.verification, verification_uri_complete: DEVICE.verification + '?user_code=7BQ5ZQ', ...extra });

test('device flow: documented start request, pending polls, then a device-bound session', async () => {
  const f = deviceFixture();
  f.respond(deviceStart());
  const info = await f.auth.deviceBegin();
  const start = new URL(f.requests[0].url);
  assert.equal(start.origin + start.pathname, DEVICE.authorize);
  assert.equal(f.requests[0].method, 'POST');
  assert.deepEqual(Object.fromEntries(start.searchParams), { client_id: '1bb50063-6b0c-4d11-bd99-387f4a91cc46', scope: 'offline_access' });
  assert.deepEqual(info, { userCode: '7BQ5ZQ', verificationUri: DEVICE.verification,
    verificationUriComplete: DEVICE.verification + '?user_code=7BQ5ZQ', expiresIn: 300, interval: 5 });
  assert.ok(!JSON.stringify(info).includes('synthetic-device-code'), 'device code never leaves the main process');
  f.respond({ error: 'authorization_pending', secret: 'must-not-leak' }, 400);
  f.respond({ error: 'slow_down' }, 400);
  f.respond(token(jwt([42])));
  await f.auth.deviceWait();
  assert.equal(f.auth.connected, true); assert.equal(f.auth.method, 'device');
  assert.deepEqual(f.slept, [5000, 5000, 10000], 'slow_down adds five seconds');
  const poll = f.requests[1];
  assert.equal(poll.url, DEVICE.token);
  assert.deepEqual(form(poll), { client_id: DEVICE.clientId, device_code: 'synthetic-device-code',
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  // Refresh uses the device client, never the web client.
  f.advance(3590000); f.respond(token(jwt([42])));
  await f.auth.access();
  assert.deepEqual(form(f.requests.at(-1)), { client_id: DEVICE.clientId, grant_type: 'refresh_token', refresh_token: 'synthetic-refresh-only' });
});

test('device flow: denial, expiry, cancellation and malformed start fail closed', async () => {
  const denied = deviceFixture(); denied.respond(deviceStart()); await denied.auth.deviceBegin();
  denied.respond({ error: 'access_denied' }, 400);
  await rejectsCode(denied.auth.deviceWait(), 'LOGIN_DENIED'); assert.equal(denied.auth.connected, false);
  await rejectsCode(denied.auth.deviceWait(), 'LOGIN_CANCELLED'); // single use

  const expired = deviceFixture(); expired.respond(deviceStart({ expires_in: 9 })); await expired.auth.deviceBegin();
  expired.respond({ error: 'authorization_pending' }, 400);
  await rejectsCode(expired.auth.deviceWait(), 'LOGIN_TIMEOUT');
  assert.equal(expired.requests.length, 2, 'no poll after expiry');

  const cancelled = deviceFixture(); cancelled.respond(deviceStart()); await cancelled.auth.deviceBegin();
  cancelled.auth.sleep = async () => { cancelled.auth.logout(); };
  await rejectsCode(cancelled.auth.deviceWait(), 'LOGIN_CANCELLED');
  assert.equal(cancelled.requests.length, 1, 'no poll after cancellation');

  for (const bad of [deviceStart({ verification_uri_complete: 'https://evil.example/oauth2/device?user_code=7BQ5ZQ' }),
    deviceStart({ verification_uri_complete: 'http://login.tado.com/oauth2/device?user_code=7BQ5ZQ' }),
    deviceStart({ verification_uri_complete: DEVICE.verification + '?user_code=OTHER1' }),
    deviceStart({ user_code: '<script>' }), deviceStart({ device_code: '' }), deviceStart({ expires_in: 0 }), null]) {
    const f = deviceFixture(); f.respond(bad);
    await rejectsCode(f.auth.deviceBegin(), 'INVALID_DEVICE_RESPONSE');
  }
});

test('device session without tado_homes claim reads homes once from /me', async () => {
  const f = deviceFixture(); f.respond(deviceStart()); await f.auth.deviceBegin();
  f.respond(token('opaque-device-token')); await f.auth.deviceWait();
  f.respond({ homes: [{ id: 42, name: 'x' }, { id: 42 }, { id: -3 }] });
  assert.deepEqual(await f.auth.homeIds(), [42]);
  assert.deepEqual(await f.auth.homeIds(), [42]);
  const me = f.requests.filter(r => r.url === 'https://my.tado.com/api/v2/me');
  assert.equal(me.length, 1);
  assert.deepEqual(me[0].headers, { Accept: 'application/json', Authorization: 'Bearer opaque-device-token' });
});

test('only whitelisted OAuth error codes are extracted from error bodies', async () => {
  const f = fixture();
  f.respond({ error: 'something <evil>' }, 400);
  await assert.rejects(f.transport.send('https://login.tado.com/oauth2/token'), e => e.oauth === null && e.status === 400);
  f.respond({ error: 'authorization_pending' }, 400);
  await assert.rejects(f.transport.send('https://login.tado.com/oauth2/token'), e => e.oauth === 'authorization_pending');
});

// ---- Quota (tado° "ratelimit" header) ----
import { Quota, parseRateLimit } from '../src/quota.mjs';

function quotaFixture() {
  let now = 1_000_000;
  const quota = new Quota({ now: () => now });
  const responses = [], requests = [];
  const transport = new Transport({ quota, fetchImpl: async (url, options) => {
    requests.push({ url, ...options });
    return responses.shift();
  } });
  const respond = (body, status = 200, headers = {}) =>
    responses.push(new Response(status === 204 ? null : JSON.stringify(body), { status, headers }));
  return { quota, transport, respond, requests, advance: ms => { now += ms; } };
}

test('ratelimit header parsing follows the documented "perday";r=…;t=… form', () => {
  assert.deepEqual(parseRateLimit('"perday";r=87'), { r: 87 });
  assert.deepEqual(parseRateLimit('"perday";r=0;t=123'), { r: 0, t: 123 });
  assert.deepEqual(parseRateLimit('"perhour";r=5, "perday";r=42'), { r: 42 });
  assert.deepEqual(parseRateLimit('perday; r=7 ; t=9'), { r: 7, t: 9 });
  for (const bad of [null, '', '"perhour";r=5', 'x'.repeat(600)]) assert.equal(parseRateLimit(bad), null);
  assert.deepEqual(parseRateLimit('"perday";r=-1;t=abc'), {});
});

test('quota follows the server figure, counts by kind, and keeps login exchanges apart', async () => {
  const f = quotaFixture();
  f.quota.begin('pieces');
  f.respond({}, 200, { ratelimit: '"perday";r=87', 'ratelimit-policy': '"perday";q=100;w=86400' });
  await f.transport.send('https://my.tado.com/api/v2/homes/42/zones');
  f.respond({}, 200); // no header: local estimate
  await f.transport.send('https://my.tado.com/api/v2/homes/42/zoneStates');
  f.quota.begin('connexion');
  f.respond({}, 200, { ratelimit: '"perday";r=1' }); // login host: never mistaken for the API quota
  await f.transport.send('https://login.tado.com/oauth2/token');
  const s = f.quota.status();
  assert.equal(s.remaining, 86); assert.equal(s.estimated, true); assert.equal(s.limit, 100);
  assert.deepEqual(s.counts, { connexion: 0, pieces: 2, historique: 0, commandes: 0, autres: 0 });
  assert.equal(s.total, 2); assert.equal(s.auth, 1);
  f.quota.forgetServer();
  assert.equal(f.quota.status().remaining, null); assert.equal(f.quota.status().total, 2);
});

test('exhausted quota: no request leaves until the announced refill time', async () => {
  const f = quotaFixture();
  f.respond({}, 429, { ratelimit: '"perday";r=0;t=120' });
  await assert.rejects(f.transport.send('https://my.tado.com/api/v2/me'), e => e.code === 'RATE_LIMITED');
  assert.equal(f.quota.status().remaining, 0);
  await assert.rejects(f.transport.send('https://hops.tado.com/homes/42/rooms'), e => e.code === 'RATE_LIMITED' && e.retryAfter === 120);
  assert.equal(f.requests.length, 1, 'blocked locally, nothing sent');
  assert.throws(() => f.quota.check({ requests: 1, atLeast: false }, { command: true }), e => e.code === 'QUOTA_EXHAUSTED');
  // Login stays possible: the API block does not cover login.tado.com.
  f.respond({}, 200); await f.transport.send('https://login.tado.com/oauth2/token');
  f.advance(121000);
  f.respond({}, 200, { ratelimit: '"perday";r=100' });
  await f.transport.send('https://my.tado.com/api/v2/me');
  assert.equal(f.quota.status().remaining, 100); assert.equal(f.quota.status().blockedUntil, null);
});

test('budget: insufficient quota throws, reads entering the reserve ask, commands use the reserve', async () => {
  const f = quotaFixture();
  f.respond({}, 200, { ratelimit: '"perday";r=12' });
  await f.transport.send('https://my.tado.com/api/v2/me');
  assert.deepEqual(f.quota.check({ requests: 2, atLeast: false }), { reserve: false });
  assert.equal(f.quota.check({ requests: 3, atLeast: true }).reserve, true);
  assert.deepEqual(f.quota.check({ requests: 3, atLeast: false }, { command: true }), { reserve: false });
  assert.throws(() => f.quota.check({ requests: 13, atLeast: false }), e => e.code === 'QUOTA_INSUFFICIENT');
  assert.deepEqual(f.quota.check({ requests: 0, atLeast: false }), { reserve: false });
  f.quota.setReserve(0);
  assert.equal(f.quota.check({ requests: 12, atLeast: false }).reserve, false);
  for (const bad of [-1, 51, 2.5, '5', null]) assert.throws(() => f.quota.setReserve(bad), e => e.code === 'INVALID_RESERVE');
  // Unknown quota: never blocks on a guess.
  assert.deepEqual(new Quota().check({ requests: 500, atLeast: false }), { reserve: false });
});

test('capabilities are read once per session; costs are estimated from memory without requests', async () => {
  const f = await ready('CLASSIC');
  const sent = f.requests.length;
  assert.deepEqual(f.client.cost('snapshot', [42, 'CLASSIC']), { requests: 2, atLeast: false });
  f.respond(contract.classic.zonesResponse); f.respond(contract.classic.statesResponse);
  await f.client.snapshot(42, 'CLASSIC');
  assert.deepEqual(f.requests.slice(sent).map(r => r.url), [contract.classic.zones, contract.classic.states]);
  assert.deepEqual(f.client.cost('snapshot', [42, 'LINE_X']), { requests: 1, atLeast: false });
  assert.deepEqual(f.client.cost('snapshot', [7, 'CLASSIC']), { requests: 2, atLeast: true });
  assert.deepEqual(f.client.cost('history', [42, 'CLASSIC', '2026-12-02'], NOW), { requests: 1, atLeast: false });
  f.respond(dayReport); await f.client.history(42, 'CLASSIC', '2026-12-02', NOW);
  assert.deepEqual(f.client.cost('history', [42, 'CLASSIC', '2026-12-02'], NOW), { requests: 0, atLeast: false });
  assert.deepEqual(f.client.cost('history', [42, 'CLASSIC', '2026-12-03'], NOW), { requests: 1, atLeast: false });
  assert.deepEqual(f.client.cost('command', []), { requests: 1, atLeast: false });
  f.client.clear();
  assert.deepEqual(f.client.cost('snapshot', [42, 'CLASSIC']), { requests: 2, atLeast: true });
});
